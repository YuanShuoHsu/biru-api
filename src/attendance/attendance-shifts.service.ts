import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  attendanceEmployee,
  attendanceEvent,
  attendanceHolidaySubstitute,
  attendanceLeaveType,
  attendanceOpenShift,
  attendanceRequest,
  attendanceSettings,
  attendanceShift,
  type AttendanceDayKind,
  type AttendanceScheduledDayKind,
  SHIFT_CHANGE_KINDS,
  type ShiftBreak,
  statutoryHoliday,
} from '../db/schema/attendance.js';
import { team, teamMember } from '../db/schema/organizations.js';
import { payrollStatement } from '../db/schema/payroll.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  DAY_MS,
  platformDateString,
  platformMidnight,
  PLATFORM_TIMEZONE,
  PLATFORM_UTC_OFFSET_MS,
  STORE_UTC_OFFSET,
  toPlatformTime,
} from '../common/constants/timezone.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  assertPayrollUnlocked,
  exportAuditChanges,
  lockEmployee,
  lockOrganization,
  type Transaction,
  writeAudit,
  writeAudits,
} from './attendance-audit.js';
import {
  badRequestError,
  cancelIrreversibleError,
  conflictError,
  forbiddenError,
  notFoundError,
  attendanceErrorCodeOf,
  runBatch,
  shiftError,
} from './attendance-errors.js';
import {
  ATTENDANCE_SHIFT_RESCHEDULED_EVENT,
  ATTENDANCE_SHIFTS_CANCELLED_EVENT,
  ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
  type AttendanceShiftRescheduledEvent,
  type AttendanceShiftsCancelledEvent,
  type AttendanceShiftsPublishedEvent,
} from './attendance-notification.events.js';
import {
  blockingRequestStatuses,
  attendanceIncomplete,
  distanceMeters,
  ipInRange,
  MAX_CONSECUTIVE_WORKDAYS,
  MAX_DAILY_WORK_SECONDS,
  MAX_SHIFT_MS,
  normalizeIp,
  OVERTIME_REVIEW_MIN_MS,
  punchLeewayMs,
  countedIntervals,
  countedRequestStatuses,
  pendingShiftChangeStatuses,
  claimedOvertimeStatuses,
  maternalNightWork,
  maternalProtectionPeriods,
  designatedDayKind,
  employeeHolidays,
  weekdayOfDate,
  scheduledLeaveSeconds,
  scheduledWorkIntervals,
  scheduledWorkSeconds,
  SHIFT_STATE_BY_LAST_ACTION,
  SHIFT_STATE_RANK,
  subtractIntervals,
  summarizeEvents,
  unreviewedOvertime,
  intervalWithinPeriods,
  weekStartOfDate,
  workPermitRequired,
} from './attendance-rules.js';
import { AttendanceHolidaySubstituteCandidatesQueryDto } from './dto/attendance-holiday-substitute.dto.js';
import type { AttendanceOtherStoreShiftResponseDto } from './dto/attendance-other-store-shift.dto.js';
import { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import {
  ATTENDANCE_SHIFT_DATE_FILTER_FIELDS,
  ATTENDANCE_SHIFT_ENUM_FILTER_FIELDS,
  ATTENDANCE_SHIFT_STRING_FILTER_FIELDS,
  AttendanceShiftExportQueryDto,
  AttendanceShiftPaginationQueryDto,
} from './dto/attendance-shift-pagination-query.dto.js';
import {
  ATTENDANCE_COPY_SKIP_REASONS,
  type AttendanceCopySkipReason,
  CopyAttendanceWeekDto,
} from './dto/copy-attendance-week.dto.js';
import { CreateAttendancePunchDto } from './dto/create-attendance-punch.dto.js';
import {
  CancelAttendanceShiftDto,
  CreateAttendanceShiftDto,
  UpdateAttendanceShiftDto,
} from './dto/create-attendance-shifts.dto.js';
import { requireActiveEmployee, requireEmployee } from './employee-lookup.js';
import { employeePlanViolation, scheduledMonthsOf } from './employee-plan.js';
import {
  holidayDatesAmong,
  loadAgreedHolidays,
  loadHolidaySubstitutes,
} from './holiday-substitutes.js';
import { assertNoAnnualLeaveOnDates } from './leave-ledger.js';
import {
  loadCountedLeaves,
  loadPlannedOvertimeInputs,
  type PlannedShift,
  plannedWorkDays,
  withPunchedIntervals,
} from './overtime-limit.js';
import { parseInterval, scheduledBreaks } from './shift-intervals.js';
import { shiftStartDate, unfinishedShift } from './shift-queries.js';
import {
  assertOtherStorePayrollUnlocked,
  loadSameEmployerSiblings,
  loadStoreTravelMinutes,
  lockSharedEmployees,
  storeTravels,
} from './sibling-stores.js';

const shiftStateCase = sql.join(
  Object.entries(SHIFT_STATE_BY_LAST_ACTION).map(
    ([action, state]) => sql`WHEN ${action} THEN ${SHIFT_STATE_RANK[state]}`,
  ),
  sql` `,
);

const approvedCorrectedEvents = sql`(SELECT correction.corrected_events
  FROM ${attendanceRequest} correction
  WHERE correction.shift_id = ${attendanceShift.id}
    AND correction.kind = 'correction'
    AND correction.status = 'approved'
  ORDER BY correction.reviewed_at DESC
  LIMIT 1)`;

const clockInAt = sql<Date | null>`CASE
  WHEN ${approvedCorrectedEvents} IS NOT NULL
    THEN (${approvedCorrectedEvents} -> 0 ->> 'occurredAt')::timestamptz
  ELSE (SELECT min(event.occurred_at) FROM ${attendanceEvent} event
    WHERE event.shift_id = ${attendanceShift.id} AND event.action = 'clockIn')
  END`.mapWith(attendanceShift.startsAt);

const clockOutAt = sql<Date | null>`CASE
  WHEN ${approvedCorrectedEvents} IS NOT NULL
    THEN (${approvedCorrectedEvents} -> -1 ->> 'occurredAt')::timestamptz
  ELSE (SELECT max(event.occurred_at) FROM ${attendanceEvent} event
    WHERE event.shift_id = ${attendanceShift.id} AND event.action = 'clockOut')
  END`.mapWith(attendanceShift.startsAt);

const CALENDAR_SHIFT_LIMIT = 500;
export const ATTENDANCE_SHIFT_EXPORT_MAX_ROWS = 10_000;
const CALENDAR_MAX_DAYS = 62;
const HOLIDAY_SUBSTITUTE_SEARCH_DAYS = 90;

export function assertCalendarRange({
  from,
  to,
}: AttendanceShiftRangeQueryDto) {
  if (
    new Date(to).getTime() - new Date(from).getTime() >
    CALENDAR_MAX_DAYS * DAY_MS
  )
    throw badRequestError('calendarRangeTooLong');
}

const SHIFT_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  teamName: 'last',
  clockInAt: 'last',
  clockOutAt: 'last',
};

const shiftMonth = (time: SQL | typeof attendanceShift.startsAt) =>
  sql`to_char((${time}) AT TIME ZONE ${PLATFORM_TIMEZONE}, 'YYYY-MM')`;

const overtimeReviewMin = sql.raw(
  `interval '${OVERTIME_REVIEW_MIN_MS} milliseconds'`,
);

// 須是 unreviewedOvertime 可能非空的超集合：沒有休息打卡時採計時段不會超出上下班區間，區間內的未付休息也同時從排定時段扣除
const mayHaveUnreviewedOvertime = sql`(
  ${clockInAt} <= ${attendanceShift.startsAt} - ${overtimeReviewMin}
  OR ${clockOutAt} >= ${attendanceShift.endsAt} + ${overtimeReviewMin}
  OR (${approvedCorrectedEvents} IS NULL AND EXISTS (SELECT 1 FROM ${attendanceEvent} rest
    WHERE rest.shift_id = ${attendanceShift.id} AND rest.action = 'breakStart'))
)`;

const payrollUnpublished = sql`NOT EXISTS (SELECT 1 FROM ${payrollStatement} published
  WHERE published.employee_id = ${attendanceShift.employeeId}
    AND published.status = 'published'
    AND published.month IN (${shiftMonth(attendanceShift.startsAt)},
      ${shiftMonth(sql`${attendanceShift.endsAt} - interval '1 millisecond'`)}))`;

const punchLeewaySql = sql`greatest(interval '0',
  make_interval(secs => ${sql.raw(String(MAX_DAILY_WORK_SECONDS))})
    - (${attendanceShift.endsAt} - ${attendanceShift.startsAt} - CASE
      WHEN ${attendanceShift.paidBreak} THEN interval '0'
      ELSE (SELECT coalesce(sum((b->>'endsAt')::timestamptz - (b->>'startsAt')::timestamptz), interval '0')
        FROM jsonb_array_elements(${attendanceShift.breaks}) b)
    END))`;

const punchableShift = sql`${unfinishedShift}
  AND (EXISTS (SELECT 1 FROM ${attendanceEvent} started WHERE started.shift_id = ${attendanceShift.id})
    OR now() BETWEEN ${attendanceShift.startsAt} - ${punchLeewaySql} AND ${attendanceShift.endsAt})`;

const { missingClockOutRemindedAt: _reminder, ...shiftRecordColumns } =
  getTableColumns(attendanceShift);

const shiftListColumns = {
  shift: shiftRecordColumns,
  employeeName: user.name,
  employeeEmail: user.email,
  teamName: team.name,
  clockInAt,
  clockOutAt,
};

type ShiftRecord = Omit<
  typeof attendanceShift.$inferSelect,
  'missingClockOutRemindedAt'
>;

type ShiftPeriod = Pick<ShiftRecord, 'employeeId' | 'endsAt' | 'startsAt'>;

export interface ShiftMove {
  shiftId: string;
  employeeId: string;
  from: ShiftPeriod;
}

type TakenShift = Pick<
  ShiftRecord,
  'employeeId' | 'endsAt' | 'startsAt' | 'teamId'
> & { dayKind: AttendanceScheduledDayKind };

const scheduledDayKindOf = ({ dayKind }: Pick<ShiftRecord, 'dayKind'>) =>
  dayKind === 'holiday' ? 'workday' : dayKind;

const assertShiftWithoutRecords = async (
  tx: Transaction,
  shift: ShiftRecord,
) => {
  const [event] = await tx
    .select({ id: attendanceEvent.id })
    .from(attendanceEvent)
    .where(eq(attendanceEvent.shiftId, shift.id))
    .limit(1);
  const [request] = await tx
    .select({ id: attendanceRequest.id })
    .from(attendanceRequest)
    .where(
      and(
        eq(attendanceRequest.shiftId, shift.id),
        notInArray(attendanceRequest.kind, [...SHIFT_CHANGE_KINDS]),
        inArray(attendanceRequest.status, blockingRequestStatuses),
      ),
    )
    .limit(1);
  const [leave] = await tx
    .select({ id: attendanceRequest.id })
    .from(attendanceRequest)
    .where(
      and(
        eq(attendanceRequest.employeeId, shift.employeeId),
        eq(attendanceRequest.kind, 'leave'),
        inArray(attendanceRequest.status, blockingRequestStatuses),
        lt(attendanceRequest.startsAt, shift.endsAt),
        sql`${attendanceRequest.endsAt} > ${shift.startsAt}`,
      ),
    )
    .limit(1);
  if (event || request || leave) throw conflictError('shiftHasRecords');
};

export const assertNoPendingShiftChange = async (
  tx: Transaction,
  shift: Pick<ShiftRecord, 'id' | 'startsAt'>,
) => {
  // 班開始後，沒處理完的換班、讓班都已失效，不擋後續更正
  if (shift.startsAt <= new Date()) return;
  const [request] = await tx
    .select({ id: attendanceRequest.id })
    .from(attendanceRequest)
    .where(
      and(
        or(
          eq(attendanceRequest.shiftId, shift.id),
          eq(attendanceRequest.counterpartShiftId, shift.id),
        ),
        inArray(attendanceRequest.kind, [...SHIFT_CHANGE_KINDS]),
        inArray(attendanceRequest.status, pendingShiftChangeStatuses),
      ),
    )
    .limit(1);
  const [open] = await tx
    .select({ id: attendanceOpenShift.id })
    .from(attendanceOpenShift)
    .where(
      and(
        eq(attendanceOpenShift.shiftId, shift.id),
        eq(attendanceOpenShift.status, 'open'),
      ),
    )
    .limit(1);
  if (request || open) throw conflictError('shiftChangePending');
};

export const findChangeableShift = async (
  tx: Transaction,
  actor: AttendanceActor,
  shiftId: string,
  from?: Pick<ShiftRecord, 'employeeId' | 'endsAt' | 'startsAt'>,
) => {
  const [shift] = await tx
    .select(shiftRecordColumns)
    .from(attendanceShift)
    .where(
      and(
        eq(attendanceShift.id, shiftId),
        eq(attendanceShift.organizationId, actor.organizationId),
        ne(attendanceShift.status, 'cancelled'),
      ),
    );
  if (!shift) throw notFoundError();
  if (shift.startsAt <= new Date()) throw conflictError('shiftStarted');
  // 申請送出後主管改過這個班，當時同意的就不是現在的時段
  if (
    from &&
    (shift.employeeId !== from.employeeId ||
      shift.startsAt.getTime() !== from.startsAt.getTime() ||
      shift.endsAt.getTime() !== from.endsAt.getTime())
  )
    throw conflictError('shiftChangeOutdated');
  return shift;
};

export const groupBy = <T, K>(items: T[], key: (item: T) => K) => {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
};

@Injectable()
export class AttendanceShiftsService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private readonly events: EventEmitter2,
  ) {}

  private announceAdded(actor: AttendanceActor, shifts: ShiftPeriod[]) {
    const upcoming = shifts.filter(({ endsAt }) => endsAt > new Date());
    if (upcoming.length)
      this.events.emit(ATTENDANCE_SHIFTS_PUBLISHED_EVENT, {
        organizationId: actor.organizationId,
        publisherUserId: actor.userId,
        shifts: upcoming.map(({ employeeId, startsAt }) => ({
          employeeId,
          startsAt,
        })),
      } satisfies AttendanceShiftsPublishedEvent);
  }

  private announceCancelled(actor: AttendanceActor, shifts: ShiftPeriod[]) {
    const upcoming = shifts.filter(({ endsAt }) => endsAt > new Date());
    if (upcoming.length)
      this.events.emit(ATTENDANCE_SHIFTS_CANCELLED_EVENT, {
        organizationId: actor.organizationId,
        cancelledByUserId: actor.userId,
        shifts: upcoming.map(({ employeeId, startsAt, endsAt }) => ({
          employeeId,
          startsAt,
          endsAt,
        })),
      } satisfies AttendanceShiftsCancelledEvent);
  }

  private announceUpdated(
    actor: AttendanceActor,
    before: ShiftPeriod,
    after: ShiftPeriod,
  ) {
    if (before.employeeId !== after.employeeId) {
      this.announceCancelled(actor, [before]);
      this.announceAdded(actor, [after]);
      return;
    }
    const { employeeId, startsAt, endsAt } = after;
    if (
      (startsAt.getTime() === before.startsAt.getTime() &&
        endsAt.getTime() === before.endsAt.getTime()) ||
      (endsAt <= new Date() && before.endsAt <= new Date())
    )
      return;
    this.events.emit(ATTENDANCE_SHIFT_RESCHEDULED_EVENT, {
      organizationId: actor.organizationId,
      rescheduledByUserId: actor.userId,
      employeeId,
      startsAt,
      endsAt,
      previous: { startsAt: before.startsAt, endsAt: before.endsAt },
    } satisfies AttendanceShiftRescheduledEvent);
  }

  async shifts(
    actor: AttendanceActor,
    query: AttendanceShiftPaginationQueryDto,
    mine: boolean,
    scope?: SQL,
  ) {
    const { limit = 10, offset = 0 } = query;
    const employeeId = mine
      ? (await requireEmployee(actor, this.db)).id
      : undefined;
    const { where, orderBy } = this.listQuery(actor, query, [
      employeeId ? eq(attendanceShift.employeeId, employeeId) : undefined,
      scope,
    ]);
    const [rows, [{ total }]] = await Promise.all([
      this.selectShiftList()
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(attendanceShift)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceShift.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .leftJoin(team, eq(team.id, attendanceShift.teamId))
        .where(where),
    ]);
    if (!rows.length) return { data: [], total };
    return { data: await this.withSummaries(actor, rows), total };
  }

  async exportShifts(
    actor: AttendanceActor,
    query: AttendanceShiftExportQueryDto,
  ) {
    const { where, orderBy } = this.listQuery(actor, query);
    const rows = await this.selectShiftList()
      .where(where)
      .orderBy(...orderBy)
      .limit(ATTENDANCE_SHIFT_EXPORT_MAX_ROWS + 1);
    if (rows.length > ATTENDANCE_SHIFT_EXPORT_MAX_ROWS)
      throw badRequestError('attendanceShiftExportTooLarge', {
        max: ATTENDANCE_SHIFT_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    const data = rows.length ? await this.withSummaries(actor, rows) : [];

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'shift.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          ATTENDANCE_SHIFT_STRING_FILTER_FIELDS,
          rows.length,
        ),
      ),
    );

    return data;
  }

  private selectShiftList() {
    return this.db
      .select(shiftListColumns)
      .from(attendanceShift)
      .innerJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceShift.employeeId),
      )
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .leftJoin(team, eq(team.id, attendanceShift.teamId));
  }

  private async withSummaries(
    actor: AttendanceActor,
    rows: {
      shift: ShiftRecord;
      employeeName: string;
      employeeEmail: string;
      teamName: string | null;
      clockInAt: Date | null;
      clockOutAt: Date | null;
    }[],
  ) {
    const ids = rows.map((row) => row.shift.id);
    const [events, corrections, overtime, [settings], leaves] =
      await Promise.all([
        this.db
          .select()
          .from(attendanceEvent)
          .where(
            and(
              eq(attendanceEvent.organizationId, actor.organizationId),
              inArray(attendanceEvent.shiftId, ids),
            ),
          )
          .orderBy(asc(attendanceEvent.occurredAt)),
        this.db
          .select()
          .from(attendanceRequest)
          .where(
            and(
              eq(attendanceRequest.organizationId, actor.organizationId),
              inArray(attendanceRequest.shiftId, ids),
              eq(attendanceRequest.kind, 'correction'),
              eq(attendanceRequest.status, 'approved'),
            ),
          )
          .orderBy(desc(attendanceRequest.reviewedAt)),
        this.db
          .select({
            shiftId: attendanceRequest.shiftId,
            startsAt: attendanceRequest.startsAt,
            endsAt: attendanceRequest.endsAt,
          })
          .from(attendanceRequest)
          .where(
            and(
              eq(attendanceRequest.organizationId, actor.organizationId),
              inArray(attendanceRequest.shiftId, ids),
              eq(attendanceRequest.kind, 'overtime'),
              inArray(attendanceRequest.status, claimedOvertimeStatuses),
            ),
          ),
        this.db
          .select({ graceMinutes: attendanceSettings.graceMinutes })
          .from(attendanceSettings)
          .where(eq(attendanceSettings.organizationId, actor.organizationId)),
        loadCountedLeaves(
          this.db,
          rows.map((row) => row.shift.employeeId),
          new Date(
            Math.min(...rows.map((row) => row.shift.startsAt.getTime())),
          ),
          new Date(Math.max(...rows.map((row) => row.shift.endsAt.getTime()))),
        ),
      ]);
    const eventsByShift = groupBy(events, (event) => event.shiftId);
    const correctionByShift = new Map<string, (typeof corrections)[number]>();
    for (const request of corrections)
      if (request.shiftId && !correctionByShift.has(request.shiftId))
        correctionByShift.set(request.shiftId, request);
    const overtimeByShift = groupBy(overtime, (request) => request.shiftId);
    const leavesByEmployee = groupBy(leaves, (leave) => leave.employeeId);
    const now = Date.now();
    const data = rows.map((row) => {
      const {
        shift,
        employeeName,
        employeeEmail,
        teamName,
        clockInAt,
        clockOutAt,
      } = row;
      const rawEvents = (eventsByShift.get(shift.id) ?? []).map(
        ({ action, occurredAt, paidBreak }) => ({
          action,
          occurredAt: occurredAt.toISOString(),
          paidBreak,
        }),
      );
      const correctedEvents = correctionByShift.get(shift.id)?.correctedEvents;
      const effectiveEvents = correctedEvents ?? rawEvents;
      const summary = summarizeEvents(effectiveEvents, shift);
      const extraWork =
        summary.state === 'completed'
          ? unreviewedOvertime(
              countedIntervals(effectiveEvents, shift),
              shift,
              (overtimeByShift.get(shift.id) ?? []).map((request) => ({
                start: request.startsAt.getTime(),
                end: request.endsAt.getTime(),
              })),
            )
          : [];
      const first = effectiveEvents[0],
        last = effectiveEvents.at(-1);
      const grace = (settings?.graceMinutes ?? 0) * 60000;
      const employeeLeaves = leavesByEmployee.get(shift.employeeId) ?? [];
      const required = subtractIntervals(
        scheduledWorkIntervals(shift),
        employeeLeaves.map(({ startsAt, endsAt }) => ({
          start: startsAt.getTime(),
          end: endsAt.getTime(),
        })),
      );
      const incomplete = attendanceIncomplete({
        dayKind: shift.dayKind,
        leaveSeconds: scheduledLeaveSeconds(shift, employeeLeaves),
        state: summary.state,
        workSeconds: scheduledWorkSeconds(shift),
      });
      return {
        ...shift,
        employeeName,
        employeeEmail,
        teamName,
        clockInAt,
        clockOutAt,
        events: effectiveEvents,
        originalEvents: correctedEvents ? rawEvents : null,
        ...summary,
        unreviewedOvertime: extraWork.map(({ start, end }) => ({
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(end).toISOString(),
        })),
        late:
          !!first &&
          !!required.length &&
          new Date(first.occurredAt).getTime() > required[0].start + grace,
        early:
          !!last &&
          last.action === 'clockOut' &&
          !!required.length &&
          new Date(last.occurredAt).getTime() < required.at(-1)!.end - grace,
        absent:
          incomplete &&
          summary.state === 'scheduled' &&
          now > shift.endsAt.getTime(),
        missingClockOut:
          incomplete &&
          summary.state !== 'scheduled' &&
          now > shift.endsAt.getTime() + punchLeewayMs(shift),
      };
    });
    return data;
  }

  private listQuery(
    actor: AttendanceActor,
    query: AttendanceShiftExportQueryDto,
    conditions: (SQL | undefined)[] = [],
  ) {
    const {
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;
    const fieldMap: Record<string, Column | SQL> = {
      employeeName: user.name,
      employeeEmail: user.email,
      teamName: team.name,
      startsAt: attendanceShift.startsAt,
      endsAt: attendanceShift.endsAt,
      clockInAt: sql`(${clockInAt}) AT TIME ZONE 'UTC'`,
      clockOutAt: sql`(${clockOutAt}) AT TIME ZONE 'UTC'`,
      dayKind: attendanceShift.dayKind,
      state: sql`CASE COALESCE(
        ${approvedCorrectedEvents} -> -1 ->> 'action',
        (SELECT event.action::text
           FROM ${attendanceEvent} event
          WHERE event.shift_id = ${attendanceShift.id}
          ORDER BY event.occurred_at DESC
          LIMIT 1))
        ${shiftStateCase} ELSE ${SHIFT_STATE_RANK.scheduled} END`,
    };
    const where = and(
      eq(attendanceShift.organizationId, actor.organizationId),
      ne(attendanceShift.status, 'cancelled'),
      ...conditions,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            ATTENDANCE_SHIFT_STRING_FILTER_FIELDS,
            ATTENDANCE_SHIFT_DATE_FILTER_FIELDS,
            ATTENDANCE_SHIFT_ENUM_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: ATTENDANCE_SHIFT_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(user.name, `%${escapeLike(value)}%`),
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(team.name, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(attendanceShift.startsAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(attendanceShift.endsAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );
    const orderBy = [
      orderByDirection(
        sortBy ? fieldMap[sortBy] : attendanceShift.startsAt,
        sortDirection,
        SHIFT_SORT_NULLS[sortBy ?? ''],
      ),
      asc(attendanceShift.id),
    ];
    return { where, orderBy, fieldMap };
  }

  async punchableShifts(actor: AttendanceActor) {
    const { data } = await this.shifts(
      actor,
      { limit: 10, sortBy: 'startsAt', sortDirection: 'asc' },
      true,
      punchableShift,
    );
    return data;
  }

  async unreviewedOvertimeShiftIds(actor: AttendanceActor, scope?: SQL) {
    const shifts = await this.allShifts(
      actor,
      and(
        sql`NOT (${unfinishedShift})`,
        mayHaveUnreviewedOvertime,
        payrollUnpublished,
        scope,
      ),
    );
    return shifts
      .filter((shift) => shift.unreviewedOvertime.length)
      .map((shift) => shift.id);
  }

  async unreviewedOvertimeShifts(
    actor: AttendanceActor,
    query: AttendanceShiftPaginationQueryDto,
  ) {
    const ids = await this.unreviewedOvertimeShiftIds(actor);
    if (!ids.length) return { data: [], total: 0 };
    return this.shifts(actor, query, false, inArray(attendanceShift.id, ids));
  }

  async incompleteAttendanceShifts(
    actor: AttendanceActor,
    query: AttendanceShiftPaginationQueryDto,
  ) {
    const shifts = await this.allShifts(
      actor,
      and(
        unfinishedShift,
        lt(attendanceShift.startsAt, sql`now()`),
        payrollUnpublished,
      ),
    );
    const ids = shifts
      .filter(({ absent, missingClockOut }) => absent || missingClockOut)
      .map((shift) => shift.id);
    if (!ids.length) return { data: [], total: 0 };
    return this.shifts(actor, query, false, inArray(attendanceShift.id, ids));
  }

  async calendarShifts(
    actor: AttendanceActor,
    { from, to }: AttendanceShiftRangeQueryDto,
  ) {
    assertCalendarRange({ from, to });
    return this.allShifts(
      actor,
      and(
        sql`${attendanceShift.endsAt} > ${new Date(from)}`,
        lt(attendanceShift.startsAt, new Date(to)),
      ),
    );
  }

  async otherStoreShifts(
    actor: AttendanceActor,
    { from, to }: AttendanceShiftRangeQueryDto,
  ): Promise<AttendanceOtherStoreShiftResponseDto[]> {
    assertCalendarRange({ from, to });
    const employees = await this.db
      .select({ id: attendanceEmployee.id, name: user.name })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(eq(attendanceEmployee.organizationId, actor.organizationId));
    if (!employees.length) return [];
    const siblings = await loadSameEmployerSiblings(
      this.db,
      employees.map(({ id }) => id),
    );
    if (!siblings.length) return [];
    const shifts = await this.db
      .select({
        id: attendanceShift.id,
        employeeId: attendanceShift.employeeId,
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
      })
      .from(attendanceShift)
      .where(
        and(
          inArray(
            attendanceShift.employeeId,
            siblings.map(({ employeeId }) => employeeId),
          ),
          ne(attendanceShift.status, 'cancelled'),
          sql`${attendanceShift.endsAt} > ${new Date(from)}`,
          lt(attendanceShift.startsAt, new Date(to)),
        ),
      )
      .orderBy(asc(attendanceShift.startsAt), asc(attendanceShift.id));
    return shifts.map(({ employeeId, ...shift }) => {
      const sibling = siblings.find((row) => row.employeeId === employeeId)!;
      return {
        ...shift,
        employeeId: sibling.ownId,
        employeeName: employees.find(({ id }) => id === sibling.ownId)!.name,
        organizationName: sibling.organizationName,
      };
    });
  }

  async holidaySubstituteCandidates(
    actor: AttendanceActor,
    { employeeId, holidayDate }: AttendanceHolidaySubstituteCandidatesQueryDto,
  ) {
    const holiday = new Date(
      `${holidayDate}T00:00:00${STORE_UTC_OFFSET}`,
    ).getTime();
    const from = weekStartOfDate(holidayDate) - PLATFORM_UTC_OFFSET_MS;
    const until =
      Math.max(holiday, platformMidnight(Date.now())) +
      HOLIDAY_SUBSTITUTE_SEARCH_DAYS * DAY_MS;
    return {
      data: await this.allShifts(
        actor,
        and(
          eq(attendanceShift.employeeId, employeeId),
          eq(attendanceShift.dayKind, 'workday'),
          sql`${attendanceShift.endsAt} > ${new Date(from)}`,
          lt(attendanceShift.startsAt, new Date(until)),
        ),
      ),
      searchUntil: platformDateString(new Date(until)),
    };
  }

  private async allShifts(actor: AttendanceActor, scope: SQL | undefined) {
    const shifts: Awaited<ReturnType<typeof this.shifts>>['data'] = [];
    let total: number;
    do {
      const page = await this.shifts(
        actor,
        {
          limit: CALENDAR_SHIFT_LIMIT,
          offset: shifts.length,
          sortBy: 'startsAt',
          sortDirection: 'asc',
        },
        false,
        scope,
      );
      shifts.push(...page.data);
      total = page.total;
      if (!page.data.length) break;
    } while (shifts.length < total);
    return shifts;
  }

  async teams(actor: AttendanceActor) {
    const [teams, memberships] = await Promise.all([
      this.db
        .select({ id: team.id, name: team.name })
        .from(team)
        .where(eq(team.organizationId, actor.organizationId))
        .orderBy(asc(team.name), asc(team.id)),
      this.db
        .select({
          teamId: teamMember.teamId,
          employeeId: attendanceEmployee.id,
        })
        .from(teamMember)
        .innerJoin(team, eq(team.id, teamMember.teamId))
        .innerJoin(
          attendanceEmployee,
          and(
            eq(attendanceEmployee.userId, teamMember.userId),
            eq(attendanceEmployee.organizationId, team.organizationId),
          ),
        )
        .where(eq(team.organizationId, actor.organizationId)),
    ]);
    return teams.map((row) => ({
      ...row,
      employeeIds: memberships
        .filter(({ teamId }) => teamId === row.id)
        .map(({ employeeId }) => employeeId),
    }));
  }

  async calendarDayKinds(
    actor: AttendanceActor,
    { from, to }: AttendanceShiftRangeQueryDto,
  ) {
    assertCalendarRange({ from, to });
    const fromDate = platformDateString(new Date(from));
    const toDate = platformDateString(new Date(to));
    const [employees, statutory] = await Promise.all([
      this.db
        .select({ employee: attendanceEmployee, employeeName: user.name })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(
          and(eq(attendanceEmployee.organizationId, actor.organizationId)),
        ),
      this.db
        .select({ date: statutoryHoliday.date, name: statutoryHoliday.name })
        .from(statutoryHoliday)
        .where(
          and(
            gte(statutoryHoliday.date, fromDate),
            lt(statutoryHoliday.date, toDate),
          ),
        ),
    ]);
    const dates: string[] = [];
    for (
      let time = platformMidnight(new Date(from).getTime());
      platformDateString(new Date(time)) < toDate;
      time += DAY_MS
    )
      dates.push(platformDateString(new Date(time)));
    const dayKinds = employees.flatMap(({ employee, employeeName }) => {
      const employedFrom = platformDateString(employee.hiredAt);
      const employedUntil =
        employee.terminatedAt && platformDateString(employee.terminatedAt);
      const ownHolidays = employeeHolidays(statutory, employee).filter(
        ({ date }) => !statutory.some((holiday) => holiday.date === date),
      );
      return dates
        .filter(
          (date) =>
            date >= employedFrom && (!employedUntil || date < employedUntil),
        )
        .flatMap((date) => {
          const holiday = ownHolidays.find((holiday) => holiday.date === date);
          const designated = designatedDayKind(employee, weekdayOfDate(date));
          return [
            ...(holiday
              ? [
                  {
                    employeeId: employee.id,
                    employeeName,
                    date,
                    dayKind: 'holiday' as const,
                    holidayName: holiday.name,
                  },
                ]
              : []),
            ...(designated && designated !== 'workday'
              ? [
                  {
                    employeeId: employee.id,
                    employeeName,
                    date,
                    dayKind: designated,
                  },
                ]
              : []),
          ];
        });
    });
    const substitutes = await loadHolidaySubstitutes(
      this.db,
      employees.map(({ employee }) => employee),
      fromDate,
      platformDateString(new Date(new Date(to).getTime() - 1)),
    );
    const pendingSubstitutes = employees.flatMap(({ employee, employeeName }) =>
      (substitutes.owed.get(employee.id) ?? [])
        .filter(
          (date) =>
            !substitutes.rows.some(
              (row) =>
                row.employeeId === employee.id && row.holidayDate === date,
            ),
        )
        .map((date) => ({
          employeeId: employee.id,
          employeeName,
          date,
          holidayName:
            substitutes.holidays
              .get(employee.id)
              ?.find((holiday) => holiday.date === date)?.name ?? '',
        })),
    );
    return { holidays: statutory, dayKinds, pendingSubstitutes };
  }

  async createShifts(
    actor: AttendanceActor,
    dtos: CreateAttendanceShiftDto[],
    dryRun = false,
  ) {
    const shifts = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      return this.createShiftsIn(tx, actor, dtos, dryRun);
    });
    if (!dryRun) this.announceAdded(actor, shifts);
    return shifts;
  }

  async createShiftsIn(
    tx: Transaction,
    actor: AttendanceActor,
    dtos: CreateAttendanceShiftDto[],
    dryRun: boolean,
  ) {
    const values = await this.prepareShifts(tx, actor, dtos);
    if (dryRun)
      return values.map((value) => ({
        ...value,
        status: 'scheduled' as const,
        createdAt: new Date(),
      }));
    return this.insertShifts(
      tx,
      actor,
      values,
      dtos as unknown as Record<string, unknown>[],
    );
  }

  async copyWeek(
    actor: AttendanceActor,
    { from, weeks, dryRun = false }: CopyAttendanceWeekDto,
  ) {
    const sourceStart = new Date(`${from}T00:00:00${STORE_UTC_OFFSET}`);
    const { added, ...result } = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const source = await tx
        .select({
          shift: attendanceShift,
          employee: attendanceEmployee,
          employeeName: user.name,
        })
        .from(attendanceShift)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceShift.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(
          and(
            eq(attendanceShift.organizationId, actor.organizationId),
            ne(attendanceShift.status, 'cancelled'),
            gte(attendanceShift.startsAt, sourceStart),
            lt(
              attendanceShift.startsAt,
              new Date(sourceStart.getTime() + 7 * DAY_MS),
            ),
          ),
        )
        .orderBy(asc(attendanceShift.startsAt), asc(attendanceShift.id));
      const copies = Array.from({ length: weeks }, (_, week) =>
        source.map((row) => ({ ...row, offset: (week + 1) * 7 * DAY_MS })),
      ).flat();
      const dtos = copies.map(
        ({ shift, employee, offset }): CreateAttendanceShiftDto => {
          const move = (date: Date | string) =>
            new Date(new Date(date).getTime() + offset).toISOString();
          return {
            employeeId: shift.employeeId,
            teamId: shift.teamId,
            startsAt: move(shift.startsAt),
            endsAt: move(shift.endsAt),
            dayKind: designatedDayKind(
              employee,
              weekdayOfDate(platformDateString(shift.startsAt)),
            )
              ? undefined
              : scheduledDayKindOf(shift),
          };
        },
      );
      const skipped = new Map<number, AttendanceCopySkipReason>();
      const values = dtos.length
        ? await this.prepareShifts(
            tx,
            actor,
            dtos,
            undefined,
            (index, reason) => skipped.set(index, reason),
          )
        : [];
      const createdIndexes = [...dtos.keys()].filter(
        (index) => !skipped.has(index),
      );
      if (!dryRun && values.length)
        await this.insertShifts(
          tx,
          actor,
          values,
          createdIndexes.map((index) => ({
            ...dtos[index],
            sourceShiftId: copies[index].shift.id,
          })),
        );
      const summary = (index: number) => ({
        sourceShiftId: copies[index].shift.id,
        employeeId: dtos[index].employeeId,
        employeeName: copies[index].employeeName,
        startsAt: dtos[index].startsAt,
        endsAt: dtos[index].endsAt,
      });
      return {
        added: values,
        created: createdIndexes.map((index, position) => ({
          ...summary(index),
          ...(!dryRun && { id: values[position].id }),
        })),
        skipped: [...skipped].map(([index, reason]) => ({
          ...summary(index),
          reason,
        })),
      };
    });
    if (!dryRun) this.announceAdded(actor, added);
    return result;
  }

  private async insertShifts(
    tx: Transaction,
    actor: AttendanceActor,
    values: Awaited<ReturnType<typeof this.prepareShifts>>,
    changes: Record<string, unknown>[],
  ) {
    const rows = await tx
      .insert(attendanceShift)
      .values(values)
      .returning(shiftRecordColumns);
    await writeAudits(
      tx,
      actor,
      'shift.create',
      values.map((value, index) => ({
        resourceId: value.id,
        changes: changes[index],
      })),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return values.map((value) => byId.get(value.id)!);
  }

  async updateShift(
    actor: AttendanceActor,
    id: string,
    dto: UpdateAttendanceShiftDto,
  ) {
    const { before, after } = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [shift] = await tx
        .select(shiftRecordColumns)
        .from(attendanceShift)
        .where(
          and(
            eq(attendanceShift.id, id),
            eq(attendanceShift.organizationId, actor.organizationId),
            ne(attendanceShift.status, 'cancelled'),
          ),
        );
      if (!shift) throw notFoundError();
      await assertShiftWithoutRecords(tx, shift);
      await assertNoPendingShiftChange(tx, shift);
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        shift.employeeId,
        shift.startsAt,
        shift.dayKind === 'workday' ? undefined : shift.endsAt,
      );
      await assertOtherStorePayrollUnlocked(tx, shift.employeeId, shift);
      const { dryRun, ...change } = dto;
      const [value] = await this.prepareShifts(
        tx,
        actor,
        [
          {
            ...change,
            employeeId: change.employeeId ?? shift.employeeId,
            teamId: change.teamId === undefined ? shift.teamId : change.teamId,
          },
        ],
        [shift],
      );
      const {
        employeeId,
        teamId,
        startsAt,
        endsAt,
        breaks,
        paidBreak,
        dayKind,
      } = value;
      const update = {
        employeeId,
        teamId,
        startsAt,
        endsAt,
        breaks,
        paidBreak,
        dayKind,
      };
      return {
        before: shift,
        after: dryRun
          ? { ...shift, ...update }
          : await this.writeShiftUpdate(tx, actor, shift, update),
      };
    });
    if (!dto.dryRun) this.announceUpdated(actor, before, after);
    return after;
  }

  private async writeShiftUpdate(
    tx: Transaction,
    actor: AttendanceActor,
    shift: ShiftRecord,
    after: Pick<
      ShiftRecord,
      | 'breaks'
      | 'dayKind'
      | 'employeeId'
      | 'endsAt'
      | 'paidBreak'
      | 'startsAt'
      | 'teamId'
    >,
  ) {
    const [row] = await tx
      .update(attendanceShift)
      .set(after)
      .where(eq(attendanceShift.id, shift.id))
      .returning(shiftRecordColumns);
    await writeAudit(tx, actor, 'shift.update', shift.id, {
      before: {
        employeeId: shift.employeeId,
        teamId: shift.teamId,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        breaks: shift.breaks,
        paidBreak: shift.paidBreak,
        dayKind: shift.dayKind,
      },
      after,
    });
    return row;
  }

  async reassignShiftsIn(
    tx: Transaction,
    actor: AttendanceActor,
    moves: ShiftMove[],
  ) {
    const { shifts, values } = await this.prepareReassignment(tx, actor, moves);
    for (const [index, shift] of shifts.entries()) {
      const {
        employeeId,
        teamId,
        startsAt,
        endsAt,
        breaks,
        paidBreak,
        dayKind,
      } = values[index];
      await this.writeShiftUpdate(tx, actor, shift, {
        employeeId,
        teamId,
        startsAt,
        endsAt,
        breaks,
        paidBreak,
        dayKind,
      });
    }
  }

  // 只檢查指定員工接下的班：違規原因可能透露對方的個資，不能讓提出換班的人看到
  async checkReassignmentIn(
    tx: Transaction,
    actor: AttendanceActor,
    moves: ShiftMove[],
    employeeId: string,
  ) {
    await this.prepareReassignment(tx, actor, moves, employeeId);
  }

  private async prepareReassignment(
    tx: Transaction,
    actor: AttendanceActor,
    moves: ShiftMove[],
    onlyEmployeeId?: string,
  ) {
    const shifts: ShiftRecord[] = [];
    for (const { from, shiftId } of moves) {
      const shift = await findChangeableShift(tx, actor, shiftId, from);
      if (!onlyEmployeeId || shift.employeeId === onlyEmployeeId)
        await this.assertShiftReleasable(tx, shift);
      shifts.push(shift);
    }
    const values = await this.prepareTakenShifts(
      tx,
      actor,
      moves
        .map(({ employeeId }, index) => ({
          employeeId,
          teamId: shifts[index].teamId,
          startsAt: shifts[index].startsAt,
          endsAt: shifts[index].endsAt,
          dayKind: scheduledDayKindOf(shifts[index]),
        }))
        .filter(
          ({ employeeId }) => !onlyEmployeeId || employeeId === onlyEmployeeId,
        ),
      shifts,
    );
    return { shifts, values };
  }

  async assertShiftReleasable(tx: Transaction, shift: ShiftRecord) {
    await assertShiftWithoutRecords(tx, shift);
    await assertPayrollUnlocked(
      tx,
      shift.organizationId,
      shift.employeeId,
      shift.startsAt,
      shift.dayKind === 'workday' ? undefined : shift.endsAt,
    );
    await assertOtherStorePayrollUnlocked(tx, shift.employeeId, shift);
  }

  async createTakenShiftIn(
    tx: Transaction,
    actor: AttendanceActor,
    shift: TakenShift,
    dryRun: boolean,
  ) {
    const values = await this.prepareTakenShifts(tx, actor, [shift]);
    if (!dryRun)
      await this.insertShifts(
        tx,
        actor,
        values,
        values.map(({ employeeId, teamId, startsAt, endsAt, dayKind }) => ({
          employeeId,
          teamId,
          startsAt,
          endsAt,
          dayKind,
        })),
      );
  }

  // 員工自己換來或認領的班不能落在他的例假或休息日：那天出勤要另計加班費，
  // 例假更只限天災、事變或突發事件（勞基法 §24、§40），要由主管自行排定
  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=40
  private async prepareTakenShifts(
    tx: Transaction,
    actor: AttendanceActor,
    taken: TakenShift[],
    replacing: ShiftRecord[] = [],
  ) {
    const employees = await tx
      .select()
      .from(attendanceEmployee)
      .where(
        and(
          eq(attendanceEmployee.organizationId, actor.organizationId),
          inArray(
            attendanceEmployee.id,
            taken.map(({ employeeId }) => employeeId),
          ),
        ),
      );
    const values = await this.prepareShifts(
      tx,
      actor,
      taken.map(({ dayKind, employeeId, endsAt, startsAt, teamId }) => {
        const date = platformDateString(startsAt);
        const employee = employees.find(({ id }) => id === employeeId);
        const keepsOwnKind =
          (employee && designatedDayKind(employee, weekdayOfDate(date))) ||
          replacing.some(
            (shift) =>
              shift.employeeId === employeeId &&
              platformDateString(shift.startsAt) === date,
          );
        return {
          employeeId,
          teamId,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
          dayKind: keepsOwnKind ? undefined : dayKind,
        };
      }),
      replacing,
    );
    if (
      values.some(({ dayKind }) =>
        ['regularLeave', 'restDay'].includes(dayKind),
      )
    )
      throw badRequestError('dayOffShiftNotAllowed');
    return values;
  }

  private async prepareShifts(
    tx: Transaction,
    actor: AttendanceActor,
    dtos: CreateAttendanceShiftDto[],
    replacing: ShiftRecord[] = [],
    skip?: (index: number, reason: AttendanceCopySkipReason) => void,
  ) {
    const values: (typeof attendanceShift.$inferInsert & {
      id: string;
      teamId: string | null;
      dayKind: AttendanceDayKind;
      paidBreak: boolean;
      breaks: ShiftBreak[];
    })[] = [];
    const replacingIds = replacing.map(({ id }) => id);
    const excludeReplaced = replacingIds.length
      ? notInArray(attendanceShift.id, replacingIds)
      : undefined;
    const employeeIds = [...new Set(dtos.map((dto) => dto.employeeId))];
    const employees = await tx
      .select()
      .from(attendanceEmployee)
      .where(
        and(
          inArray(attendanceEmployee.id, employeeIds),
          eq(attendanceEmployee.organizationId, actor.organizationId),
        ),
      );
    const teamIds = [...new Set(dtos.flatMap(({ teamId }) => teamId ?? []))];
    const teamMemberships = teamIds.length
      ? await tx
          .select({ teamId: teamMember.teamId, userId: teamMember.userId })
          .from(teamMember)
          .innerJoin(team, eq(team.id, teamMember.teamId))
          .where(
            and(
              inArray(teamMember.teamId, teamIds),
              eq(team.organizationId, actor.organizationId),
            ),
          )
      : [];
    const intervals = dtos.map((dto) =>
      parseInterval(dto.startsAt, dto.endsAt),
    );
    const dates = intervals.map(({ startsAt }) => platformDateString(startsAt));
    const years = [...new Set(dates.map((date) => date.slice(0, 4)))];
    const holidays = await tx
      .select({ date: statutoryHoliday.date })
      .from(statutoryHoliday)
      .where(
        and(
          gte(statutoryHoliday.date, `${years[0]}-01-01`),
          lte(statutoryHoliday.date, `${years.at(-1)}-12-31`),
        ),
      );
    if (
      years.some((year) => !holidays.some(({ date }) => date.startsWith(year)))
    )
      throw badRequestError('holidayCalendarMissing');
    const isHoliday = (
      employee: typeof attendanceEmployee.$inferSelect,
      date: string,
    ) =>
      holidays.some((holiday) => holiday.date === date) ||
      employee.indigenousHolidays.includes(date);
    const replacedSubstitutes = replacingIds.length
      ? (
          await tx
            .select({
              employeeId: attendanceHolidaySubstitute.employeeId,
              startsAt: attendanceShift.startsAt,
            })
            .from(attendanceHolidaySubstitute)
            .innerJoin(
              attendanceShift,
              eq(attendanceShift.id, attendanceHolidaySubstitute.shiftId),
            )
            .where(inArray(attendanceHolidaySubstitute.shiftId, replacingIds))
        ).map(({ employeeId, startsAt }) => ({
          employeeId,
          date: platformDateString(startsAt),
        }))
      : [];
    const weekStart = (date: Date) =>
      platformMidnight(date.getTime()) -
      ((toPlatformTime(date).getUTCDay() + 6) % 7) * DAY_MS;
    const scheduledStarts = intervals.map(({ startsAt }) => startsAt);
    const nearbyFrom = Math.min(
      ...scheduledStarts.map((startsAt) =>
        Math.min(
          weekStart(startsAt) - DAY_MS,
          platformMidnight(startsAt.getTime()) -
            MAX_CONSECUTIVE_WORKDAYS * DAY_MS,
        ),
      ),
    );
    const nearbyTo = Math.max(
      ...scheduledStarts.map((startsAt) =>
        Math.max(
          weekStart(startsAt) + 8 * DAY_MS,
          platformMidnight(startsAt.getTime()) +
            (MAX_CONSECUTIVE_WORKDAYS + 1) * DAY_MS,
        ),
      ),
    );
    const agreedHolidays = await loadAgreedHolidays(
      tx,
      employees,
      platformDateString(new Date(nearbyFrom)),
      platformDateString(new Date(nearbyTo)),
    );
    const siblings = await lockSharedEmployees(tx, employeeIds);
    const sameEmployer = siblings.filter((sibling) => sibling.sameEmployer);
    const ownIdOf = new Map([
      ...employeeIds.map((id) => [id, id] as const),
      ...sameEmployer.map(
        ({ employeeId, ownId }) => [employeeId, ownId] as const,
      ),
    ]);
    const relatedIds = [...ownIdOf.keys()];
    const toOwn = <T extends { employeeId: string }>(row: T): T => ({
      ...row,
      employeeId: ownIdOf.get(row.employeeId)!,
    });
    const travelMinutes = await loadStoreTravelMinutes(tx, [
      actor.organizationId,
      ...sameEmployer.map(({ organizationId }) => organizationId),
    ]);
    const existingRows = await withPunchedIntervals(
      tx,
      await tx
        .select({
          id: attendanceShift.id,
          organizationId: attendanceShift.organizationId,
          employeeId: attendanceShift.employeeId,
          startsAt: attendanceShift.startsAt,
          endsAt: attendanceShift.endsAt,
          breaks: attendanceShift.breaks,
          paidBreak: attendanceShift.paidBreak,
          dayKind: attendanceShift.dayKind,
        })
        .from(attendanceShift)
        .where(
          and(
            inArray(attendanceShift.employeeId, relatedIds),
            ne(attendanceShift.status, 'cancelled'),
            excludeReplaced,
            gte(attendanceShift.startsAt, new Date(nearbyFrom)),
            lt(attendanceShift.startsAt, new Date(nearbyTo)),
          ),
        ),
    );
    const existingShifts = existingRows.map(toOwn);
    const students = new Set(
      employees
        .filter(({ legalStatus }) => legalStatus === 'foreignStudent')
        .map(({ id }) => id),
    );
    const otherEmployerIds = new Map(
      siblings
        .filter(
          (sibling) => !sibling.sameEmployer && students.has(sibling.ownId),
        )
        .map(({ employeeId, ownId }) => [employeeId, ownId]),
    );
    const otherEmployerShifts = otherEmployerIds.size
      ? await tx
          .select({
            employeeId: attendanceShift.employeeId,
            startsAt: attendanceShift.startsAt,
            endsAt: attendanceShift.endsAt,
            breaks: attendanceShift.breaks,
            paidBreak: attendanceShift.paidBreak,
          })
          .from(attendanceShift)
          .where(
            and(
              inArray(attendanceShift.employeeId, [...otherEmployerIds.keys()]),
              ne(attendanceShift.status, 'cancelled'),
              gte(attendanceShift.startsAt, new Date(nearbyFrom)),
              lt(attendanceShift.startsAt, new Date(nearbyTo)),
            ),
          )
      : [];
    const existingShiftIds = existingShifts.map(({ id }) => id);
    const existingOvertime = existingShiftIds.length
      ? await tx
          .select({
            shiftId: attendanceRequest.shiftId,
            startsAt: attendanceRequest.startsAt,
            endsAt: attendanceRequest.endsAt,
          })
          .from(attendanceRequest)
          .where(
            and(
              inArray(attendanceRequest.shiftId, existingShiftIds),
              eq(attendanceRequest.kind, 'overtime'),
              inArray(attendanceRequest.status, blockingRequestStatuses),
            ),
          )
      : [];
    const leavesByEmployee = groupBy(
      existingShiftIds.length
        ? (
            await loadCountedLeaves(
              tx,
              relatedIds,
              new Date(nearbyFrom),
              new Date(nearbyTo),
            )
          ).map(toOwn)
        : [],
      (leave) => leave.employeeId,
    );
    const from = new Date(
      Math.min(...intervals.map((interval) => interval.startsAt.getTime())),
    );
    const to = new Date(
      Math.max(...intervals.map((interval) => interval.endsAt.getTime())),
    );
    const reservedRest = (
      await tx
        .select()
        .from(attendanceRequest)
        .where(
          and(
            inArray(attendanceRequest.employeeId, relatedIds),
            inArray(attendanceRequest.status, countedRequestStatuses),
            eq(attendanceRequest.kind, 'overtime'),
            sql`(${attendanceRequest.emergency} ->> 'makeupStartsAt')::timestamptz < ${to}`,
            sql`(${attendanceRequest.emergency} ->> 'makeupEndsAt')::timestamptz > ${from}`,
          ),
        )
    ).map(toOwn);
    const bookedRows = await tx
      .select({
        employeeId: attendanceShift.employeeId,
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
      })
      .from(attendanceShift)
      .where(
        and(
          inArray(attendanceShift.employeeId, relatedIds),
          ne(attendanceShift.status, 'cancelled'),
          excludeReplaced,
          lt(attendanceShift.startsAt, to),
          sql`${attendanceShift.endsAt} > ${from}`,
        ),
      );
    const booked = bookedRows.filter(({ employeeId }) =>
      employeeIds.includes(employeeId),
    );
    const bookedElsewhere = bookedRows
      .filter(({ employeeId }) => !employeeIds.includes(employeeId))
      .map(toOwn);
    const bookedLeave = (
      await tx
        .select({
          employeeId: attendanceRequest.employeeId,
          startsAt: attendanceRequest.startsAt,
          endsAt: attendanceRequest.endsAt,
        })
        .from(attendanceRequest)
        .where(
          and(
            inArray(attendanceRequest.employeeId, relatedIds),
            eq(attendanceRequest.kind, 'leave'),
            inArray(attendanceRequest.status, blockingRequestStatuses),
            lt(attendanceRequest.startsAt, to),
            sql`${attendanceRequest.endsAt} > ${from}`,
          ),
        )
    ).map(toOwn);
    const collides = (
      rows: { employeeId: string; startsAt: Date; endsAt: Date }[],
      employeeId: string,
      startsAt: Date,
      endsAt: Date,
    ) =>
      rows.some(
        (row) =>
          row.employeeId === employeeId &&
          row.startsAt < endsAt &&
          row.endsAt > startsAt,
      );
    const describeShift = async (
      error: unknown,
      employeeId: string,
      period?: string,
    ) => {
      if (dtos.length === 1 || !attendanceErrorCodeOf(error)) return error;
      const [found] = await tx
        .select({ name: user.name })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(
          and(
            eq(attendanceEmployee.id, employeeId),
            eq(attendanceEmployee.organizationId, actor.organizationId),
          ),
        );
      return found
        ? shiftError(error, [found.name, period].filter(Boolean).join(' '))
        : error;
    };
    for (const [index, dto] of dtos.entries()) {
      try {
        const interval = intervals[index];
        if (
          interval.endsAt.getTime() - interval.startsAt.getTime() >
          MAX_SHIFT_MS
        )
          throw badRequestError('shiftTooLong');
        const breaks = scheduledBreaks(interval);
        const employee = employees.find(({ id }) => id === dto.employeeId);
        if (
          !employee ||
          interval.startsAt < employee.hiredAt ||
          (employee.terminatedAt && interval.endsAt > employee.terminatedAt)
        )
          throw badRequestError('employeeNotEnabled');
        if (
          dto.teamId &&
          !teamMemberships.some(
            ({ teamId, userId }) =>
              teamId === dto.teamId && userId === employee.userId,
          )
        )
          throw badRequestError('employeeNotInTeam');
        if (
          workPermitRequired(employee.legalStatus) &&
          !intervalWithinPeriods(
            employee.workPermits,
            interval.startsAt,
            interval.endsAt,
          )
        )
          throw badRequestError('workPermitRequired');
        if (
          maternalNightWork(
            scheduledWorkIntervals({
              ...interval,
              breaks,
              paidBreak: false,
            }),
            maternalProtectionPeriods(employee),
          )
        )
          throw badRequestError('maternalNightWork');
        const replaced = replacing.find(
          (shift) =>
            shift.employeeId === dto.employeeId &&
            platformDateString(shift.startsAt) === dates[index],
        );
        const scheduledKind =
          designatedDayKind(employee, weekdayOfDate(dates[index])) ??
          dto.dayKind ??
          (replaced && scheduledDayKindOf(replaced));
        if (!scheduledKind) throw badRequestError('dayKindRequired');
        if (dto.dayKind && dto.dayKind !== scheduledKind)
          throw badRequestError('restDayDesignationConflict');
        if (
          replacedSubstitutes.some(
            ({ employeeId, date }) =>
              employeeId !== dto.employeeId ||
              date !== dates[index] ||
              scheduledKind !== 'workday',
          )
        )
          throw badRequestError('holidaySubstituteInvalid');
        const sameDay = [...existingShifts, ...values].filter(
          (shift) =>
            shift.employeeId === dto.employeeId &&
            platformDateString(shift.startsAt) === dates[index],
        );
        const sameDayKinds = new Set(sameDay.map((shift) => shift.dayKind));
        const dayKind: AttendanceDayKind =
          scheduledKind === 'workday' &&
          (isHoliday(employee, dates[index]) ||
            sameDayKinds.has('holiday') ||
            replacedSubstitutes.length > 0)
            ? 'holiday'
            : scheduledKind;
        if (skip && dayKind !== 'workday') {
          skip(index, dayKind);
          continue;
        }
        if ([...sameDayKinds].some((kind) => kind !== dayKind))
          throw conflictError('inconsistentDayKind');
        const id = randomUUID();
        const sameDayShifts: PlannedShift[] = [
          ...sameDay,
          {
            ...interval,
            id,
            organizationId: actor.organizationId,
            dayKind,
            breaks,
            paidBreak: false,
          },
        ];
        if (
          dayKind !== 'regularLeave' &&
          plannedWorkDays(
            sameDayShifts,
            existingOvertime,
            leavesByEmployee.get(dto.employeeId) ?? [],
            travelMinutes,
          ).some(({ seconds }) => seconds > MAX_DAILY_WORK_SECONDS)
        )
          throw badRequestError('scheduledDailyHoursExceeded');
        await assertPayrollUnlocked(
          tx,
          actor.organizationId,
          dto.employeeId,
          interval.startsAt,
          dayKind === 'workday' ? undefined : interval.endsAt,
        );
        await assertOtherStorePayrollUnlocked(tx, dto.employeeId, interval);
        if (
          reservedRest.some(
            (request) =>
              request.employeeId === dto.employeeId &&
              request.emergency &&
              interval.startsAt < new Date(request.emergency.makeupEndsAt) &&
              interval.endsAt > new Date(request.emergency.makeupStartsAt),
          )
        )
          throw conflictError('reservedMakeupRest');
        if (
          collides(booked, dto.employeeId, interval.startsAt, interval.endsAt)
        )
          throw conflictError('overlappingShift');
        if (
          collides(
            bookedElsewhere,
            dto.employeeId,
            interval.startsAt,
            interval.endsAt,
          )
        )
          throw conflictError('overlappingOtherStoreShift');
        for (const travel of storeTravels(
          sameDayShifts.map((shift) => ({ ...shift, punched: undefined })),
          travelMinutes,
        )) {
          if (travel.shiftId !== id && travel.fromShiftId !== id) continue;
          if (travel.minutes === null)
            throw badRequestError('storeTravelTimeRequired');
          if (travel.gapMs < travel.minutes * 60_000)
            throw badRequestError('storeTravelTimeTooShort');
        }
        if (
          collides(
            bookedLeave,
            dto.employeeId,
            interval.startsAt,
            interval.endsAt,
          )
        )
          throw conflictError('overlappingLeave');
        booked.push({ employeeId: dto.employeeId, ...interval });
        values.push({
          ...dto,
          ...interval,
          teamId: dto.teamId ?? null,
          dayKind,
          breaks,
          paidBreak: false,
          id,
          organizationId: actor.organizationId,
        });
      } catch (error) {
        const code = attendanceErrorCodeOf(error);
        const reason = ATTENDANCE_COPY_SKIP_REASONS.find(
          (value) => value === code,
        );
        if (!skip || !reason)
          throw await describeShift(error, dto.employeeId, dates[index]);
        skip(index, reason);
      }
    }
    for (const employee of employees) {
      const scheduled = values.filter(
        ({ employeeId }) => employeeId === employee.id,
      );
      if (!scheduled.length) continue;
      const violation = employeePlanViolation({
        employee,
        scheduled,
        existing: existingShifts.filter(
          ({ employeeId }) => employeeId === employee.id,
        ),
        otherEmployerShifts: otherEmployerShifts.filter(
          ({ employeeId }) => otherEmployerIds.get(employeeId) === employee.id,
        ),
        agreedHolidays: agreedHolidays.get(employee.id) ?? [],
        overtime: await loadPlannedOvertimeInputs(
          tx,
          actor.organizationId,
          employee.id,
          scheduledMonthsOf(scheduled),
          replacingIds,
        ),
      });
      if (violation)
        throw await describeShift(
          badRequestError(violation.code),
          employee.id,
          violation.period,
        );
    }
    return values;
  }

  async cancelShift(
    actor: AttendanceActor,
    id: string,
    dto: CancelAttendanceShiftDto,
  ) {
    const cancelled = await this.writeShiftCancel(actor, id, dto);
    if (cancelled) this.announceCancelled(actor, [cancelled]);
    return { id };
  }

  private writeShiftCancel(
    actor: AttendanceActor,
    id: string,
    { irreversible = false, reason: rawReason = '' }: CancelAttendanceShiftDto,
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [shift] = await tx
        .select()
        .from(attendanceShift)
        .where(
          and(
            eq(attendanceShift.id, id),
            eq(attendanceShift.organizationId, actor.organizationId),
          ),
        );
      if (!shift) throw notFoundError();
      if (shift.status === 'cancelled') return null;
      const reason = rawReason.trim();
      if (shift.startsAt <= new Date() && !reason)
        throw badRequestError('cancelReasonRequired');
      await assertShiftWithoutRecords(tx, shift);
      await assertNoPendingShiftChange(tx, shift);
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        shift.employeeId,
        shift.startsAt,
        shift.dayKind === 'workday' ? undefined : shift.endsAt,
      );
      await assertOtherStorePayrollUnlocked(tx, shift.employeeId, shift);
      if (!irreversible)
        try {
          await this.prepareRestore(tx, actor, shift);
        } catch (error) {
          const code = attendanceErrorCodeOf(error);
          if (code) throw cancelIrreversibleError(code);
          throw error;
        }
      await tx
        .update(attendanceShift)
        .set({ status: 'cancelled' })
        .where(eq(attendanceShift.id, id));
      if (shift.dayKind === 'holiday') {
        const date = platformDateString(shift.startsAt);
        const [employee] = await tx
          .select({ indigenousHolidays: attendanceEmployee.indigenousHolidays })
          .from(attendanceEmployee)
          .where(eq(attendanceEmployee.id, shift.employeeId));
        const stillHolidays = await holidayDatesAmong(
          tx,
          { id: shift.employeeId, ...employee },
          [date],
        );
        if (!stillHolidays.has(date))
          await this.setOtherSameDayShiftsKind(
            tx,
            actor,
            shift,
            'holiday',
            'workday',
          );
      }
      await writeAudit(tx, actor, 'shift.cancel', id, {
        ...(reason && { reason }),
        ...(irreversible && { irreversible }),
      });
      return shift;
    });
  }

  async cancelShifts(actor: AttendanceActor, ids: string[]) {
    const cancelled: ShiftPeriod[] = [];
    const result = await runBatch(ids, async (id) => {
      const shift = await this.writeShiftCancel(actor, id, {});
      if (shift) cancelled.push(shift);
    });
    this.announceCancelled(actor, cancelled);
    return result;
  }

  private async setOtherSameDayShiftsKind(
    tx: Transaction,
    actor: AttendanceActor,
    shift: typeof attendanceShift.$inferSelect,
    from: AttendanceDayKind,
    to: AttendanceDayKind,
  ) {
    const others = await tx
      .select({ id: attendanceShift.id })
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, shift.employeeId),
          ne(attendanceShift.id, shift.id),
          ne(attendanceShift.status, 'cancelled'),
          eq(attendanceShift.dayKind, from),
          eq(shiftStartDate, platformDateString(shift.startsAt)),
        ),
      );
    if (!others.length) return;
    await assertPayrollUnlocked(
      tx,
      actor.organizationId,
      shift.employeeId,
      shift.startsAt,
    );
    await tx
      .update(attendanceShift)
      .set({ dayKind: to })
      .where(
        inArray(
          attendanceShift.id,
          others.map(({ id }) => id),
        ),
      );
  }

  private prepareRestore(
    tx: Transaction,
    actor: AttendanceActor,
    shift: typeof attendanceShift.$inferSelect,
  ) {
    return this.prepareShifts(
      tx,
      actor,
      [
        {
          employeeId: shift.employeeId,
          teamId: shift.teamId,
          startsAt: shift.startsAt.toISOString(),
          endsAt: shift.endsAt.toISOString(),
        },
      ],
      [shift],
    );
  }

  async restoreShift(actor: AttendanceActor, id: string) {
    const restored = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [shift] = await tx
        .select()
        .from(attendanceShift)
        .where(
          and(
            eq(attendanceShift.id, id),
            eq(attendanceShift.organizationId, actor.organizationId),
          ),
        );
      if (!shift) throw notFoundError();
      if (shift.status !== 'cancelled') return null;
      const [substitute] = await tx
        .select({ id: attendanceHolidaySubstitute.id })
        .from(attendanceHolidaySubstitute)
        .where(eq(attendanceHolidaySubstitute.shiftId, id));
      if (substitute) {
        await assertNoAnnualLeaveOnDates(tx, shift.employeeId, [
          platformDateString(shift.startsAt),
        ]);
        await this.setOtherSameDayShiftsKind(
          tx,
          actor,
          shift,
          'workday',
          'holiday',
        );
      }
      const [{ breaks, dayKind }] = await this.prepareRestore(tx, actor, shift);
      await tx
        .update(attendanceShift)
        .set({ status: 'scheduled', breaks, dayKind })
        .where(eq(attendanceShift.id, id));
      await writeAudit(tx, actor, 'shift.restore', id, {});
      return shift;
    });
    if (restored) this.announceAdded(actor, [restored]);
    return { id };
  }

  async punch(
    actor: AttendanceActor,
    dto: CreateAttendancePunchDto,
    sourceIp: string,
  ) {
    return this.db.transaction(async (tx) => {
      const employee = await requireActiveEmployee(actor, tx);
      await lockEmployee(tx, actor.organizationId, employee.id);
      const [existing] = await tx
        .select()
        .from(attendanceEvent)
        .where(
          and(
            eq(attendanceEvent.organizationId, actor.organizationId),
            eq(attendanceEvent.employeeId, employee.id),
            eq(attendanceEvent.idempotencyKey, dto.idempotencyKey),
          ),
        );
      if (existing) {
        if (existing.shiftId !== dto.shiftId || existing.action !== dto.action)
          throw conflictError('idempotencyConflict');
        return { id: existing.id, occurredAt: existing.occurredAt };
      }
      const [settings] = await tx
        .select()
        .from(attendanceSettings)
        .where(eq(attendanceSettings.organizationId, actor.organizationId));
      if (!settings) throw badRequestError('settingsRequired');
      const ip = normalizeIp(sourceIp);
      if (!settings.allowedIps.some((range) => ipInRange(ip, range)))
        throw forbiddenError('ipNotAllowed');
      const now = new Date();
      const [parentalLeave] = await tx
        .select({ id: attendanceRequest.id })
        .from(attendanceRequest)
        .innerJoin(
          attendanceLeaveType,
          eq(attendanceRequest.leaveTypeId, attendanceLeaveType.id),
        )
        .where(
          and(
            eq(attendanceRequest.organizationId, actor.organizationId),
            eq(attendanceLeaveType.organizationId, actor.organizationId),
            eq(attendanceRequest.employeeId, employee.id),
            eq(attendanceRequest.kind, 'leave'),
            eq(attendanceLeaveType.statutoryKind, 'parental'),
            inArray(attendanceRequest.status, [
              'approved',
              'cancellationPending',
            ]),
            sql`${attendanceRequest.startsAt} <= ${now}`,
            sql`${attendanceRequest.endsAt} > ${now}`,
          ),
        )
        .limit(1);
      if (parentalLeave) throw conflictError('parentalLeaveActive');
      const age = now.getTime() - new Date(dto.locatedAt).getTime();
      if (
        age > 60000 ||
        age < -5000 ||
        distanceMeters(settings, dto) + dto.accuracy > settings.radiusMeters
      )
        throw forbiddenError('locationNotAllowed');
      const [shift] = await tx
        .select()
        .from(attendanceShift)
        .where(
          and(
            eq(attendanceShift.id, dto.shiftId),
            eq(attendanceShift.organizationId, actor.organizationId),
            eq(attendanceShift.employeeId, employee.id),
            ne(attendanceShift.status, 'cancelled'),
          ),
        );
      if (!shift) throw notFoundError();
      const events = await tx
        .select()
        .from(attendanceEvent)
        .where(eq(attendanceEvent.shiftId, shift.id))
        .orderBy(asc(attendanceEvent.occurredAt));
      const [corrected] = await tx
        .select({ id: attendanceRequest.id })
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.shiftId, shift.id),
            eq(attendanceRequest.kind, 'correction'),
            eq(attendanceRequest.status, 'approved'),
          ),
        )
        .limit(1);
      if (corrected) throw conflictError('shiftHasCorrection');
      if (dto.action === 'clockIn') {
        if (
          now > shift.endsAt ||
          now.getTime() < shift.startsAt.getTime() - punchLeewayMs(shift)
        )
          throw badRequestError('outsideShiftWindow');
        const [active] = await tx
          .select({ id: attendanceShift.id })
          .from(attendanceShift)
          .where(
            and(
              eq(attendanceShift.organizationId, actor.organizationId),
              eq(attendanceShift.employeeId, employee.id),
              ne(attendanceShift.id, shift.id),
              ne(attendanceShift.status, 'cancelled'),
              sql`EXISTS (SELECT 1 FROM ${attendanceEvent} started WHERE started.shift_id = ${attendanceShift.id})`,
              unfinishedShift,
            ),
          )
          .limit(1);
        if (active) throw conflictError('activeShiftExists');
      }
      const ownEvents = events.map(({ action, occurredAt, paidBreak }) => ({
        action,
        occurredAt: occurredAt.toISOString(),
        paidBreak,
      }));
      const { availableActions } = summarizeEvents(ownEvents, shift);
      const last = events.at(-1);
      if (
        !availableActions.includes(dto.action) ||
        (last && last.occurredAt >= now)
      )
        throw badRequestError('invalidEventSequence');
      const [row] = await tx
        .insert(attendanceEvent)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          employeeId: employee.id,
          shiftId: shift.id,
          action: dto.action,
          occurredAt: now,
          latitude: dto.latitude,
          longitude: dto.longitude,
          accuracy: dto.accuracy,
          sourceIp: ip,
          paidBreak: shift.paidBreak,
          idempotencyKey: dto.idempotencyKey,
        })
        .returning();
      return { id: row.id, occurredAt: row.occurredAt };
    });
  }
}
