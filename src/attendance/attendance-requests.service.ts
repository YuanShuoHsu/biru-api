import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  lt,
  ne,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { randomUUID } from 'node:crypto';

import { isAuthorized } from '../auth/permissions.js';
import {
  DAY_MS,
  PLATFORM_UTC_OFFSET_MS,
  platformDateString,
  platformMonthStart,
} from '../common/constants/timezone.js';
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
  attendanceLeaveBalance,
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceOpenShift,
  attendanceParentalReturn,
  attendanceRequest,
  attendanceShift,
} from '../db/schema/attendance.js';
import { member } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  assertPayrollUnlocked,
  lockOrganization,
  writeAudit,
  type Transaction,
} from './attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
  runBatch,
} from './attendance-errors.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import {
  ATTENDANCE_REQUEST_REVIEWED_EVENT,
  ATTENDANCE_REQUEST_SUBMITTED_EVENT,
  OVERTIME_REVOCATION_REQUESTED_EVENT,
  OVERTIME_REVOCATION_REVIEWED_EVENT,
  type AttendanceNotificationKind,
  type AttendanceRequestReviewedEvent,
  type AttendanceRequestSubmittedEvent,
  type OvertimeRevocationRequestedEvent,
  type OvertimeRevocationReviewedEvent,
  SHIFT_RELEASE_FILLED_EVENT,
  type ShiftReleaseFilledEvent,
  OPEN_SHIFTS_ADDED_EVENT,
  type OpenShiftsAddedEvent,
} from './attendance-notification.events.js';
import {
  blockingRequestStatuses,
  countedIntervals,
  countedRequestStatuses,
  claimedOvertimeStatuses,
  JOB_SEARCH_DAYS_PER_WEEK,
  maternalNightWork,
  maternalProtectionPeriods,
  MAX_DAILY_WORK_SECONDS,
  NOTICE_TERMINATION_REASONS,
  pendingShiftChangeStatuses,
  punchLeewayMs,
  summarizeEvents,
  unreviewedOvertime,
  weekStartOfDate,
} from './attendance-rules.js';
import { AttendanceLeaveEstimateQueryDto } from './dto/attendance-leave-estimate.dto.js';
import {
  ATTENDANCE_REQUEST_DATE_FILTER_FIELDS,
  ATTENDANCE_REQUEST_ENUM_FILTER_FIELDS,
  ATTENDANCE_REQUEST_STRING_FILTER_FIELDS,
  AttendanceRequestPaginationQueryDto,
} from './dto/attendance-request-pagination-query.dto.js';
import { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import { CreateAttendanceRequestDto } from './dto/create-attendance-request.dto.js';
import type {
  RequestOvertimeRevocationDto,
  ReviewOvertimeRevocationDto,
} from './dto/overtime-revocation.dto.js';
import { ReviewAttendanceExtraWorkDto } from './dto/review-attendance-extra-work.dto.js';
import {
  ReviewAttendanceBatchDto,
  ReviewAttendanceRequestDto,
  reviewReasonOf,
} from './dto/review-attendance-request.dto.js';
import {
  loadOneEmployeeHours,
  weeklyMinutesAt,
  weeklyMinutesOf,
} from './employee-hours.js';
import { requireActiveEmployee, requireEmployee } from './employee-lookup.js';
import {
  countedLeaves,
  coversDayOffShift,
  leaveBalanceRow,
  leaveCaseUsage,
  leaveMinutes,
  leaveYear,
  matchLeaveCase,
  childcareLeaveMinutes,
  statutoryBalance,
} from './leave-ledger.js';
import {
  anniversary,
  calendarLeaveMinutes,
  earliestReturn,
  effectivePaidPercent,
  hasStatutoryQuota,
  isCalendarLeave,
  isChildLeave,
  isEventLeave,
  requiresMedicalCertificate,
  statutoryLeavePeriod,
} from './leave-rules.js';
import {
  isMedicalLeave,
  loadMedicalLedger,
  MAX_MEDICAL_LEAVE_MS,
} from './medical-leave.js';
import {
  parentalLeaveErrors,
  parentalMode,
  parentalPeriodTooShort,
} from './parental-leave.js';
import {
  assertCaseNotReturned,
  assertNoParentalReturn,
  loadChildLeaves,
} from './parental-ledger.js';
import {
  assertRestoredHoursFit,
  loadPlannedOvertimeInputs,
  overtimeLimitViolation,
  plannedWorkDays,
} from './overtime-limit.js';
import {
  assertOtherStorePayrollUnlocked,
  lockSharedEmployees,
} from './sibling-stores.js';
import {
  healthCheckStatusSql,
  hygieneTrainingStatusSql,
} from './food-hygiene-status.js';
import {
  approveShiftChange,
  closeOpenShift,
  isShiftChange,
} from './shift-changes.js';
import { parseInterval } from './shift-intervals.js';
import {
  AttendanceShiftsService,
  assertCalendarRange,
} from './attendance-shifts.service.js';
import { unfinishedShift } from './shift-queries.js';
import {
  assertIndependentReview,
  independentReviewSql,
  reviewerUserIds,
  selfReviewAllowance,
} from './review-separation.js';
import { workPermitStatusSql } from './work-permit-status.js';

const CALENDAR_LEAVE_LIMIT = 500;

const REQUEST_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  leaveTypeName: 'last',
  leaveTypeStatutoryKind: 'last',
  reviewReason: 'last',
  revocationReason: 'last',
};

type AttendanceRequestRow = typeof attendanceRequest.$inferSelect;

const counterpartEmployee = alias(attendanceEmployee, 'counterpart_employee');

const counterpartUser = alias(user, 'counterpart_user');
const INVOLVED_USER_IDS = [
  attendanceEmployee.userId,
  counterpartEmployee.userId,
];

type AttendanceShiftRow = typeof attendanceShift.$inferSelect;

const cancellationKindOf = ({ kind }: Pick<AttendanceRequestRow, 'kind'>) =>
  kind === 'overtime' ? 'overtimeCancellation' : 'cancellation';

const assertOvertimeNotStarted = async (
  tx: Transaction,
  { shiftId, startsAt }: Pick<AttendanceRequestRow, 'shiftId' | 'startsAt'>,
) => {
  if (startsAt <= new Date()) throw conflictError('overtimeStarted');
  const [clockedBefore] = await tx
    .select({ id: attendanceEvent.id })
    .from(attendanceEvent)
    .innerJoin(attendanceShift, eq(attendanceShift.id, attendanceEvent.shiftId))
    .where(
      and(
        eq(attendanceEvent.shiftId, shiftId!),
        gte(attendanceShift.startsAt, startsAt),
      ),
    )
    .limit(1);
  if (clockedBefore) throw conflictError('overtimeStarted');
};

@Injectable()
export class AttendanceRequestsService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private readonly shifts: AttendanceShiftsService,
    private readonly leaves: AttendanceLeavesService,
    private readonly events: EventEmitter2,
  ) {}

  private notifySubmitted(
    request: AttendanceRequestRow,
    kind: AttendanceRequestSubmittedEvent['kind'],
  ) {
    this.events.emit(ATTENDANCE_REQUEST_SUBMITTED_EVENT, {
      organizationId: request.organizationId,
      employeeId: request.employeeId,
      kind,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
    } satisfies AttendanceRequestSubmittedEvent);
  }

  private notifyReviewed(
    actor: AttendanceActor,
    request: AttendanceRequestRow,
    kind: AttendanceNotificationKind,
    status: AttendanceRequestReviewedEvent['status'],
  ) {
    this.events.emit(ATTENDANCE_REQUEST_REVIEWED_EVENT, {
      organizationId: request.organizationId,
      employeeId: request.employeeId,
      kind,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      reviewerUserId: actor.userId,
      status,
      reason: request.reviewReason ?? '',
    } satisfies AttendanceRequestReviewedEvent);
  }

  async reviewCounts(actor: AttendanceActor) {
    const [selfReview, reviewers] = await Promise.all([
      selfReviewAllowance(this.db, actor),
      reviewerUserIds(this.db, actor.organizationId, 'attendanceRequest'),
    ]);
    const [
      [requests],
      [parentalReturns],
      extraWork,
      holidaySubstitutes,
      workPermits,
      healthChecks,
      hygieneTrainings,
    ] = await Promise.all([
      isAuthorized(actor.role, { attendanceRequest: ['update'] })
        ? this.db
            .select({ count: count() })
            .from(attendanceRequest)
            .innerJoin(
              attendanceEmployee,
              eq(attendanceEmployee.id, attendanceRequest.employeeId),
            )
            .leftJoin(
              counterpartEmployee,
              eq(
                counterpartEmployee.id,
                attendanceRequest.counterpartEmployeeId,
              ),
            )
            .where(
              and(
                eq(attendanceRequest.organizationId, actor.organizationId),
                inArray(attendanceRequest.status, [
                  'pending',
                  'cancellationPending',
                ]),
                independentReviewSql(
                  actor.userId,
                  reviewers,
                  INVOLVED_USER_IDS,
                ),
              ),
            )
        : [{ count: 0 }],
      isAuthorized(actor.role, { parentalReturn: ['update'] })
        ? this.db
            .select({ count: count() })
            .from(attendanceParentalReturn)
            .innerJoin(
              attendanceEmployee,
              eq(attendanceEmployee.id, attendanceParentalReturn.employeeId),
            )
            .where(
              and(
                eq(
                  attendanceParentalReturn.organizationId,
                  actor.organizationId,
                ),
                eq(attendanceParentalReturn.status, 'pending'),
                selfReview.parentalReturn
                  ? undefined
                  : ne(attendanceEmployee.userId, actor.userId),
              ),
            )
        : [{ count: 0 }],
      isAuthorized(actor.role, { attendanceRequest: ['update'] })
        ? this.shifts.unreviewedOvertimeShiftIds(
            actor,
            selfReview.attendanceRequest
              ? undefined
              : ne(attendanceEmployee.userId, actor.userId),
          )
        : [],
      isAuthorized(actor.role, { shift: ['update'] })
        ? this.leaves.unresolvedHolidaySubstitutes(actor)
        : 0,
      this.countEmployeesDue(actor, workPermitStatusSql),
      this.countEmployeesDue(actor, healthCheckStatusSql),
      this.countEmployeesDue(actor, hygieneTrainingStatusSql),
    ]);
    return {
      requests: requests.count,
      parentalReturns: parentalReturns.count,
      extraWork: extraWork.length,
      holidaySubstitutes,
      workPermits,
      healthChecks,
      hygieneTrainings,
    };
  }

  private async countEmployeesDue(actor: AttendanceActor, status: SQL) {
    if (!isAuthorized(actor.role, { employee: ['update'] })) return 0;
    const [{ total }] = await this.db
      .select({ total: count() })
      .from(attendanceEmployee)
      // 員工頁只列出現有成員，已移除的成員無從補登，不計入
      .innerJoin(
        member,
        and(
          eq(member.organizationId, attendanceEmployee.organizationId),
          eq(member.userId, attendanceEmployee.userId),
        ),
      )
      .where(
        and(
          eq(attendanceEmployee.organizationId, actor.organizationId),
          inArray(status, ['expiring', 'invalid']),
        ),
      );
    return total;
  }

  async requests(
    actor: AttendanceActor,
    query: AttendanceRequestPaginationQueryDto,
    mine: boolean,
    scope?: SQL,
  ) {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;
    const employeeId = mine
      ? (await requireEmployee(actor, this.db)).id
      : undefined;
    const fieldMap: Record<string, Column | SQL> = {
      employeeName: user.name,
      employeeEmail: user.email,
      leaveTypeName: attendanceLeaveType.name,
      leaveTypeStatutoryKind: attendanceLeaveType.statutoryKind,
      reason: attendanceRequest.reason,
      reviewReason: attendanceRequest.reviewReason,
      revocationReason: attendanceRequest.revocationReason,
      startsAt: attendanceRequest.startsAt,
      endsAt: attendanceRequest.endsAt,
      kind: attendanceRequest.kind,
      status: attendanceRequest.status,
    };
    const where = and(
      eq(attendanceRequest.organizationId, actor.organizationId),
      employeeId
        ? or(
            eq(attendanceRequest.employeeId, employeeId),
            eq(attendanceRequest.counterpartEmployeeId, employeeId),
          )
        : undefined,
      scope,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            ATTENDANCE_REQUEST_STRING_FILTER_FIELDS,
            ATTENDANCE_REQUEST_DATE_FILTER_FIELDS,
            ATTENDANCE_REQUEST_ENUM_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: ATTENDANCE_REQUEST_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(user.name, `%${escapeLike(value)}%`),
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(attendanceLeaveType.name, `%${escapeLike(value)}%`),
          ilike(attendanceRequest.reason, `%${escapeLike(value)}%`),
          ilike(attendanceRequest.reviewReason, `%${escapeLike(value)}%`),
          ilike(attendanceRequest.revocationReason, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(attendanceRequest.startsAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(attendanceRequest.endsAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );
    const reviewers = await reviewerUserIds(
      this.db,
      actor.organizationId,
      'attendanceRequest',
    );
    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          request: attendanceRequest,
          reviewable: reviewers.includes(actor.userId)
            ? independentReviewSql(actor.userId, reviewers, INVOLVED_USER_IDS)
            : sql<boolean>`false`,
          employeeName: user.name,
          employeeEmail: user.email,
          leaveTypeName: attendanceLeaveType.name,
          leaveTypeStatutoryKind: attendanceLeaveType.statutoryKind,
          leaveCaseStartsAt: attendanceLeaveCase.startsAt,
          returnPending: sql<boolean>`EXISTS (SELECT 1 FROM ${attendanceParentalReturn} pending
            WHERE pending.request_id = ${attendanceRequest.id} AND pending.status = 'pending')`,
          shiftStartsAt: attendanceShift.startsAt,
          shiftEndsAt: attendanceShift.endsAt,
          shiftDayKind: attendanceShift.dayKind,
          counterpartEmployeeName: counterpartUser.name,
          openShiftStatus: attendanceOpenShift.status,
        })
        .from(attendanceRequest)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceRequest.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .leftJoin(
          attendanceLeaveType,
          eq(attendanceLeaveType.id, attendanceRequest.leaveTypeId),
        )
        .leftJoin(
          attendanceLeaveCase,
          eq(attendanceLeaveCase.id, attendanceRequest.leaveCaseId),
        )
        .leftJoin(
          attendanceShift,
          eq(attendanceShift.id, attendanceRequest.shiftId),
        )
        .leftJoin(
          counterpartEmployee,
          eq(counterpartEmployee.id, attendanceRequest.counterpartEmployeeId),
        )
        .leftJoin(
          counterpartUser,
          eq(counterpartUser.id, counterpartEmployee.userId),
        )
        .leftJoin(
          attendanceOpenShift,
          eq(attendanceOpenShift.id, attendanceRequest.openShiftId),
        )
        .where(where)
        .orderBy(
          orderByDirection(
            sortBy ? fieldMap[sortBy] : attendanceRequest.createdAt,
            sortDirection,
            REQUEST_SORT_NULLS[sortBy ?? ''],
          ),
          asc(attendanceRequest.id),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(attendanceRequest)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceRequest.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .leftJoin(
          attendanceLeaveType,
          eq(attendanceLeaveType.id, attendanceRequest.leaveTypeId),
        )
        .where(where),
    ]);
    const correctionShiftIds = data.flatMap(({ request }) =>
      request.kind === 'correction' && request.shiftId ? [request.shiftId] : [],
    );
    const events = correctionShiftIds.length
      ? await this.db
          .select()
          .from(attendanceEvent)
          .where(
            and(
              eq(attendanceEvent.organizationId, actor.organizationId),
              inArray(attendanceEvent.shiftId, correctionShiftIds),
            ),
          )
          .orderBy(asc(attendanceEvent.occurredAt))
      : [];
    return {
      data: data.map(
        ({
          request,
          reviewable,
          employeeName,
          employeeEmail,
          leaveTypeName,
          leaveTypeStatutoryKind,
          leaveCaseStartsAt,
          returnPending,
          shiftStartsAt,
          shiftEndsAt,
          shiftDayKind,
          counterpartEmployeeName,
          openShiftStatus,
        }) => ({
          ...request,
          reviewable,
          employeeName,
          employeeEmail,
          leaveTypeName,
          leaveTypeStatutoryKind,
          calendarLeave:
            !!leaveTypeStatutoryKind && isCalendarLeave(leaveTypeStatutoryKind),
          parentalMode:
            leaveTypeStatutoryKind === 'parental'
              ? parentalMode(request)
              : null,
          earliestReturnsAt:
            leaveTypeStatutoryKind && leaveCaseStartsAt
              ? earliestReturn(leaveTypeStatutoryKind, {
                  ...request,
                  caseStartsAt: leaveCaseStartsAt,
                })
              : null,
          returnPending,
          shiftStartsAt,
          shiftEndsAt,
          shiftDayKind,
          counterpartEmployeeName,
          openShiftStatus,
          isCounterpart:
            !!employeeId && request.counterpartEmployeeId === employeeId,
          originalEvents:
            request.kind === 'correction'
              ? events
                  .filter((event) => event.shiftId === request.shiftId)
                  .map(({ action, occurredAt, paidBreak }) => ({
                    action,
                    occurredAt: occurredAt.toISOString(),
                    paidBreak,
                  }))
              : null,
        }),
      ),
      total,
    };
  }

  async calendarLeaves(
    actor: AttendanceActor,
    { from, to }: AttendanceShiftRangeQueryDto,
  ) {
    assertCalendarRange({ from, to });
    const leaves: Awaited<ReturnType<typeof this.requests>>['data'] = [];
    let total: number;
    do {
      const page = await this.requests(
        actor,
        {
          limit: CALENDAR_LEAVE_LIMIT,
          offset: leaves.length,
          sortBy: 'startsAt',
          sortDirection: 'asc',
        },
        false,
        and(
          eq(attendanceRequest.kind, 'leave'),
          inArray(attendanceRequest.status, countedRequestStatuses),
          gt(attendanceRequest.endsAt, new Date(from)),
          lt(attendanceRequest.startsAt, new Date(to)),
        ),
      );
      leaves.push(...page.data);
      total = page.total;
      if (!page.data.length) break;
    } while (leaves.length < total);
    return leaves;
  }

  estimateLeave(actor: AttendanceActor, dto: AttendanceLeaveEstimateQueryDto) {
    return this.db.transaction(async (tx) => {
      const { policy, minutes } = await this.proposedLeave(
        tx,
        actor,
        await requireActiveEmployee(actor, tx),
        dto,
        parseInterval(dto.startsAt, dto.endsAt),
      );
      return { minutes, calendarLeave: isCalendarLeave(policy.statutoryKind) };
    });
  }

  async createRequest(actor: AttendanceActor, dto: CreateAttendanceRequestDto) {
    const row = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee =
        dto.kind === 'correction'
          ? await requireEmployee(actor, tx)
          : await requireActiveEmployee(actor, tx);
      const interval = parseInterval(dto.startsAt, dto.endsAt);
      if (!dto.reason.trim()) throw badRequestError('reasonRequired');
      if (dto.kind === 'leave') {
        const { policy, minutes } = await this.proposedLeave(
          tx,
          actor,
          employee,
          dto,
          interval,
        );
        const [row] = await tx
          .insert(attendanceRequest)
          .values({
            id: randomUUID(),
            organizationId: actor.organizationId,
            employeeId: employee.id,
            kind: 'leave',
            ...interval,
            leaveTypeId: policy.id,
            leaveCaseId: dto.leaveCaseId,
            reason: dto.reason.trim(),
          })
          .returning();
        await writeAudit(tx, actor, 'request.create', row.id, {
          kind: dto.kind,
          minutes,
        });
        return row;
      }
      if (!dto.shiftId) throw badRequestError('shiftRequired');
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
      await this.assertRequestPayrollUnlocked(tx, {
        kind: dto.kind,
        organizationId: actor.organizationId,
        employeeId: employee.id,
        shiftId: shift.id,
        ...interval,
      });
      if (dto.kind === 'overtime')
        await this.assertOvertimeFits(tx, shift, interval);
      if (dto.kind === 'correction') {
        if (
          !dto.correctedEvents ||
          summarizeEvents(dto.correctedEvents, shift).state !== 'completed'
        )
          throw badRequestError('invalidEventSequence');
        const leewayMs = punchLeewayMs(shift);
        if (
          interval.startsAt.getTime() < shift.startsAt.getTime() - leewayMs ||
          interval.startsAt > shift.endsAt ||
          interval.endsAt < shift.startsAt ||
          interval.endsAt.getTime() > shift.endsAt.getTime() + leewayMs
        )
          throw badRequestError('invalidInterval');
        if (
          dto.correctedEvents.some(
            (event) => new Date(event.occurredAt) > new Date(),
          )
        )
          throw badRequestError('futureCorrection');
        if (
          new Date(dto.correctedEvents[0].occurredAt).getTime() !==
            interval.startsAt.getTime() ||
          new Date(dto.correctedEvents.at(-1)!.occurredAt).getTime() !==
            interval.endsAt.getTime()
        )
          throw badRequestError('invalidInterval');
      }
      const [pending] = await tx
        .select({ id: attendanceRequest.id })
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.shiftId, shift.id),
            eq(attendanceRequest.kind, dto.kind),
            eq(attendanceRequest.status, 'pending'),
          ),
        )
        .limit(1);
      if (pending) throw conflictError('pendingRequestExists');
      const [row] = await tx
        .insert(attendanceRequest)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          employeeId: employee.id,
          shiftId: shift.id,
          kind: dto.kind,
          ...interval,
          reason: dto.reason.trim(),
          correctedEvents:
            dto.kind === 'correction' ? dto.correctedEvents : null,
        })
        .returning();
      await writeAudit(tx, actor, 'request.create', row.id, { kind: dto.kind });
      return row;
    });
    this.notifySubmitted(row, row.kind);
    return row;
  }

  async review(
    actor: AttendanceActor,
    id: string,
    dto: ReviewAttendanceRequestDto,
  ) {
    let kind: AttendanceNotificationKind = 'leave';
    let change: Awaited<ReturnType<typeof approveShiftChange>> = {};
    const result = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [row] = await tx
        .select({
          request: attendanceRequest,
          userId: attendanceEmployee.userId,
          counterpartUserId: sql<string | null>`(SELECT counterpart.user_id
            FROM ${attendanceEmployee} counterpart
            WHERE counterpart.id = ${attendanceRequest.counterpartEmployeeId})`,
        })
        .from(attendanceRequest)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceRequest.employeeId),
        )
        .where(
          and(
            eq(attendanceRequest.id, id),
            eq(attendanceRequest.organizationId, actor.organizationId),
          ),
        );
      if (!row) throw notFoundError();
      await assertIndependentReview(tx, actor, 'attendanceRequest', [
        row.userId,
        ...(row.counterpartUserId ? [row.counterpartUserId] : []),
      ]);
      const { request } = row;
      kind =
        request.status === 'cancellationPending'
          ? cancellationKindOf(request)
          : request.kind;
      if (request.status === 'cancellationPending') {
        await assertNoParentalReturn(tx, request.id);
        return this.reviewCancellation(tx, actor, request, dto);
      }
      if (request.status === 'counterpartPending' && dto.status === 'approved')
        throw conflictError('swapCounterpartPending');
      if (
        !pendingShiftChangeStatuses.some((status) => status === request.status)
      )
        throw conflictError('requestAlreadyReviewed');
      const reason = reviewReasonOf(dto);
      if (dto.status === 'approved' && isShiftChange(request.kind))
        change = await approveShiftChange(tx, actor, this.shifts, request);
      else if (dto.status === 'approved') {
        await this.assertRequestPayrollUnlocked(tx, request);
        if (request.kind === 'overtime')
          await this.approveOvertime(tx, actor, request, dto);
        if (request.kind === 'correction')
          await this.assertCorrectionFits(tx, request);
        if (request.kind === 'leave')
          await this.approveLeave(tx, actor, request, dto);
      }
      const [result] = await tx
        .update(attendanceRequest)
        .set({
          status: dto.status,
          reviewedBy: actor.userId,
          reviewedAt: new Date(),
          reviewReason: reason || null,
        })
        .where(eq(attendanceRequest.id, id))
        .returning();
      await writeAudit(tx, actor, 'request.review', id, {
        status: dto.status,
        reason,
      });
      return result;
    });
    this.notifyReviewed(actor, result, kind, dto.status);
    this.notifyShiftChange(actor, result, dto.status, change);
    return result;
  }

  private notifyShiftChange(
    actor: AttendanceActor,
    request: AttendanceRequestRow,
    status: AttendanceRequestReviewedEvent['status'],
    {
      openShift,
      rejected = [],
      release,
    }: Awaited<ReturnType<typeof approveShiftChange>>,
  ) {
    if (request.kind === 'swap')
      this.notifyReviewed(
        actor,
        {
          ...request,
          employeeId: request.counterpartEmployeeId!,
          startsAt: request.counterpartStartsAt!,
          endsAt: request.counterpartEndsAt!,
        },
        'swap',
        status,
      );
    for (const claim of rejected)
      this.notifyReviewed(actor, claim, 'claim', 'rejected');
    if (release)
      this.events.emit(SHIFT_RELEASE_FILLED_EVENT, {
        organizationId: release.organizationId,
        employeeId: release.employeeId,
        claimantEmployeeId: request.employeeId,
        startsAt: release.startsAt,
        endsAt: release.endsAt,
      } satisfies ShiftReleaseFilledEvent);
    if (openShift)
      this.events.emit(OPEN_SHIFTS_ADDED_EVENT, {
        organizationId: actor.organizationId,
        addedByUserId: actor.userId,
        shifts: [{ ...openShift, releasedByEmployeeId: request.employeeId }],
      } satisfies OpenShiftsAddedEvent);
  }

  reviewBatch(
    actor: AttendanceActor,
    { ids, ...dto }: ReviewAttendanceBatchDto,
  ) {
    reviewReasonOf(dto);
    return runBatch(ids, (id) => this.review(actor, id, dto));
  }

  async reviewExtraWorkBatch(
    actor: AttendanceActor,
    { ids, ...dto }: ReviewAttendanceBatchDto,
  ) {
    reviewReasonOf(dto);
    const { data } = await this.shifts.shifts(
      actor,
      { limit: ids.length },
      false,
      inArray(attendanceShift.id, ids),
    );
    return runBatch(ids, async (id) => {
      const intervals = data.find(
        (shift) => shift.id === id,
      )?.unreviewedOvertime;
      if (!intervals?.length) throw badRequestError('invalidInterval');
      const requests = await this.db.transaction(async (tx) => {
        const reviewed: AttendanceRequestRow[] = [];
        for (const interval of intervals)
          reviewed.push(
            await this.reviewExtraWorkIn(tx, actor, id, {
              ...dto,
              ...interval,
            }),
          );
        return reviewed;
      });
      for (const request of requests)
        this.notifyReviewed(actor, request, 'extraWork', dto.status);
    });
  }

  async reviewExtraWork(
    actor: AttendanceActor,
    shiftId: string,
    dto: ReviewAttendanceExtraWorkDto,
  ) {
    const request = await this.db.transaction((tx) =>
      this.reviewExtraWorkIn(tx, actor, shiftId, dto),
    );
    this.notifyReviewed(actor, request, 'extraWork', dto.status);
    return request;
  }

  private async reviewExtraWorkIn(
    tx: Transaction,
    actor: AttendanceActor,
    shiftId: string,
    dto: ReviewAttendanceExtraWorkDto,
  ) {
    await lockOrganization(tx, actor.organizationId);
    const [row] = await tx
      .select({ shift: attendanceShift, userId: attendanceEmployee.userId })
      .from(attendanceShift)
      .innerJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceShift.employeeId),
      )
      .where(
        and(
          eq(attendanceShift.id, shiftId),
          eq(attendanceShift.organizationId, actor.organizationId),
          ne(attendanceShift.status, 'cancelled'),
        ),
      );
    if (!row) throw notFoundError();
    await assertIndependentReview(tx, actor, 'attendanceRequest', [row.userId]);
    const { shift } = row;
    const interval = parseInterval(dto.startsAt, dto.endsAt);
    const reason = reviewReasonOf(dto);
    const [correction] = await tx
      .select({ correctedEvents: attendanceRequest.correctedEvents })
      .from(attendanceRequest)
      .where(
        and(
          eq(attendanceRequest.shiftId, shift.id),
          eq(attendanceRequest.kind, 'correction'),
          eq(attendanceRequest.status, 'approved'),
        ),
      )
      .orderBy(desc(attendanceRequest.reviewedAt))
      .limit(1);
    const events =
      correction?.correctedEvents ??
      (
        await tx
          .select()
          .from(attendanceEvent)
          .where(eq(attendanceEvent.shiftId, shift.id))
          .orderBy(asc(attendanceEvent.occurredAt))
      ).map(({ action, occurredAt, paidBreak }) => ({
        action,
        occurredAt: occurredAt.toISOString(),
        paidBreak,
      }));
    const overtime = await tx
      .select()
      .from(attendanceRequest)
      .where(
        and(
          eq(attendanceRequest.shiftId, shift.id),
          eq(attendanceRequest.kind, 'overtime'),
          inArray(attendanceRequest.status, claimedOvertimeStatuses),
        ),
      );
    if (
      overtime.some(({ status }) =>
        ['pending', 'cancellationPending'].includes(status),
      )
    )
      throw conflictError('pendingRequestExists');
    const extraWork =
      summarizeEvents(events, shift).state === 'completed'
        ? unreviewedOvertime(
            countedIntervals(events, shift),
            shift,
            overtime.map((request) => ({
              start: request.startsAt.getTime(),
              end: request.endsAt.getTime(),
            })),
          )
        : [];
    if (
      !extraWork.some(
        ({ start, end }) =>
          start <= interval.startsAt.getTime() &&
          interval.endsAt.getTime() <= end,
      )
    )
      throw badRequestError('invalidInterval');
    await this.assertRequestPayrollUnlocked(tx, {
      kind: 'overtime',
      organizationId: actor.organizationId,
      employeeId: shift.employeeId,
      shiftId: shift.id,
      ...interval,
    });
    if (dto.status === 'approved')
      await this.assertOvertimeFits(
        tx,
        shift,
        interval,
        overtime.filter((request) => request.status === 'approved'),
      );
    const reviewedAt = new Date();
    const [request] = await tx
      .insert(attendanceRequest)
      .values({
        id: randomUUID(),
        organizationId: actor.organizationId,
        employeeId: shift.employeeId,
        shiftId: shift.id,
        kind: 'overtime',
        status: dto.status,
        ...interval,
        reason,
        reviewedBy: actor.userId,
        reviewReason: reason || null,
        reviewedAt,
      })
      .returning();
    if (dto.status === 'approved')
      await this.approveOvertime(tx, actor, request, dto);
    await writeAudit(tx, actor, 'request.reviewExtraWork', request.id, {
      shiftId: shift.id,
      startsAt: dto.startsAt,
      endsAt: dto.endsAt,
      status: dto.status,
      reason,
    });
    return request;
  }

  private async reviewCancellation(
    tx: Transaction,
    actor: AttendanceActor,
    request: AttendanceRequestRow,
    dto: ReviewAttendanceRequestDto,
  ) {
    const reason = reviewReasonOf(dto);
    if (dto.status === 'approved') {
      if (request.kind === 'overtime')
        await assertOvertimeNotStarted(tx, request);
      await this.assertRequestPayrollUnlocked(tx, request);
      if (request.kind === 'leave')
        await this.restoreLeaveBalance(tx, actor, request);
    }
    const status =
      dto.status === 'approved'
        ? ('cancelled' as const)
        : ('approved' as const);
    const [result] = await tx
      .update(attendanceRequest)
      .set({
        status,
        reviewedBy: actor.userId,
        reviewedAt: new Date(),
        reviewReason: reason || null,
      })
      .where(eq(attendanceRequest.id, request.id))
      .returning();
    if (status === 'cancelled' && request.kind === 'leave')
      await assertRestoredHoursFit(
        tx,
        actor.organizationId,
        request.employeeId,
        request,
      );
    await writeAudit(
      tx,
      actor,
      request.kind === 'overtime'
        ? 'overtime.cancelReview'
        : 'leave.cancelReview',
      request.id,
      { status, reason },
    );
    return result;
  }

  private async restoreLeaveBalance(
    tx: Transaction,
    actor: AttendanceActor,
    request: AttendanceRequestRow,
  ) {
    const [policy] = await tx
      .select()
      .from(attendanceLeaveType)
      .where(eq(attendanceLeaveType.id, request.leaveTypeId!));
    if (policy?.requiresBalance) {
      const balance = await leaveBalanceRow(
        tx,
        request.employeeId,
        policy.id,
        request.startsAt,
      );
      if (
        !balance ||
        request.leaveMinutes === null ||
        balance.usedMinutes < request.leaveMinutes
      )
        throw conflictError('insufficientLeaveBalance');
      await tx
        .update(attendanceLeaveBalance)
        .set({ usedMinutes: balance.usedMinutes - request.leaveMinutes })
        .where(eq(attendanceLeaveBalance.id, balance.id));
      await writeAudit(tx, actor, 'leave.restore', balance.id, {
        requestId: request.id,
        minutes: request.leaveMinutes,
      });
    }
  }

  private async assertRequestPayrollUnlocked(
    tx: Transaction,
    request: Pick<
      AttendanceRequestRow,
      | 'employeeId'
      | 'endsAt'
      | 'kind'
      | 'organizationId'
      | 'shiftId'
      | 'startsAt'
    >,
  ) {
    if (request.kind === 'leave') {
      await assertPayrollUnlocked(
        tx,
        request.organizationId,
        request.employeeId,
        request.startsAt,
      );
      return assertOtherStorePayrollUnlocked(tx, request.employeeId, request);
    }
    const [shift] = await tx
      .select({
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
      })
      .from(attendanceShift)
      .where(eq(attendanceShift.id, request.shiftId!));
    await assertPayrollUnlocked(
      tx,
      request.organizationId,
      request.employeeId,
      new Date(Math.min(request.startsAt.getTime(), shift.startsAt.getTime())),
      new Date(Math.max(request.endsAt.getTime(), shift.endsAt.getTime())),
    );
    await assertOtherStorePayrollUnlocked(tx, request.employeeId, shift);
  }

  private async assertOvertimeFits(
    tx: Transaction,
    shift: AttendanceShiftRow,
    interval: { endsAt: Date; startsAt: Date },
    approvedOvertime: { endsAt: Date; startsAt: Date }[] = [],
  ) {
    const workday = shift.dayKind === 'workday';
    const touches = (other: { endsAt: Date; startsAt: Date }) =>
      interval.startsAt.getTime() === other.endsAt.getTime() ||
      interval.endsAt.getTime() === other.startsAt.getTime();
    const inside =
      interval.startsAt >= shift.startsAt && interval.endsAt <= shift.endsAt;
    const adjacent =
      touches(shift) || (!inside && approvedOvertime.some(touches));
    if (workday ? !adjacent : !adjacent && !inside)
      throw badRequestError('invalidInterval');
    const [protection] = await tx
      .select({
        pregnancyPeriods: attendanceEmployee.pregnancyPeriods,
        nursingPeriods: attendanceEmployee.nursingPeriods,
      })
      .from(attendanceEmployee)
      .where(eq(attendanceEmployee.id, shift.employeeId));
    if (
      maternalNightWork(
        [
          {
            start: interval.startsAt.getTime(),
            end: interval.endsAt.getTime(),
          },
        ],
        maternalProtectionPeriods(protection),
      )
    )
      throw badRequestError('maternalNightWork');
    const date = platformDateString(shift.startsAt);
    const month = date.slice(0, 7);
    await lockSharedEmployees(tx, [shift.employeeId]);
    const planned = await loadPlannedOvertimeInputs(
      tx,
      shift.organizationId,
      shift.employeeId,
      [month],
    );
    const days = plannedWorkDays(
      // 只看打卡會漏掉這次申請中沒打到卡的時段，之後補打卡就能繞過上限
      planned.shifts.map((item) =>
        item.id === shift.id ? { ...item, punched: undefined } : item,
      ),
      [...planned.overtime, { shiftId: shift.id, ...interval }],
      planned.leaves,
      planned.travelMinutes,
    );
    if (
      shift.dayKind !== 'regularLeave' &&
      days.some(
        (day) => day.date === date && day.seconds > MAX_DAILY_WORK_SECONDS,
      )
    )
      throw badRequestError('dailyHoursExceeded');
    const violation = overtimeLimitViolation(days, planned.limits, [month]);
    if (violation) throw badRequestError(violation);
  }

  private async approveOvertime(
    tx: Transaction,
    actor: AttendanceActor,
    request: AttendanceRequestRow,
    dto: ReviewAttendanceRequestDto,
  ) {
    const [shift] = await tx
      .select()
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.id, request.shiftId!),
          eq(attendanceShift.organizationId, actor.organizationId),
          eq(attendanceShift.employeeId, request.employeeId),
        ),
      );
    if (!shift) throw notFoundError();
    if (shift.dayKind !== 'regularLeave') {
      if (dto.emergency) throw badRequestError('invalidEmergencyDetails');
      return;
    }
    if (!dto.emergency) throw badRequestError('emergencyDetailsRequired');
    const makeup = parseInterval(
      dto.emergency.makeupStartsAt,
      dto.emergency.makeupEndsAt,
    );
    if (
      makeup.startsAt < shift.endsAt ||
      makeup.endsAt.getTime() - makeup.startsAt.getTime() < DAY_MS ||
      new Date(dto.emergency.reportedAt) > new Date()
    )
      throw badRequestError('invalidEmergencyDetails');
    const [conflict] = await tx
      .select()
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, request.employeeId),
          ne(attendanceShift.status, 'cancelled'),
          lt(attendanceShift.startsAt, makeup.endsAt),
          sql`${attendanceShift.endsAt} > ${makeup.startsAt}`,
        ),
      );
    if (conflict) throw conflictError('overlappingShift');
    await tx
      .update(attendanceRequest)
      .set({ emergency: dto.emergency })
      .where(eq(attendanceRequest.id, request.id));
  }

  private async assertCorrectionFits(
    tx: Transaction,
    request: AttendanceRequestRow,
  ) {
    const proposed = request.correctedEvents!;
    const [changedEvent] = await tx
      .select({ id: attendanceEvent.id })
      .from(attendanceEvent)
      .where(
        and(
          eq(attendanceEvent.shiftId, request.shiftId!),
          sql`${attendanceEvent.receivedAt} > ${request.createdAt}`,
        ),
      )
      .limit(1);
    if (changedEvent) throw conflictError('correctionSourceChanged');
    const start = new Date(proposed[0].occurredAt),
      end = new Date(proposed.at(-1)!.occurredAt);
    const nearby = await tx
      .select({ id: attendanceShift.id })
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, request.employeeId),
          ne(attendanceShift.id, request.shiftId!),
          or(
            sql`EXISTS (SELECT 1 FROM ${attendanceRequest} other
              WHERE other.shift_id = ${attendanceShift.id}
                AND other.kind = 'correction' AND other.status = 'approved'
                AND other.starts_at < ${end} AND other.ends_at > ${start})`,
            and(
              sql`EXISTS (SELECT 1 FROM ${attendanceEvent} opening
                WHERE opening.shift_id = ${attendanceShift.id}
                  AND opening.occurred_at < ${end})`,
              or(
                sql`EXISTS (SELECT 1 FROM ${attendanceEvent} later
                  WHERE later.shift_id = ${attendanceShift.id}
                    AND later.occurred_at > ${start})`,
                unfinishedShift,
              ),
            ),
          ),
        ),
      );
    const shiftIds = nearby.map((shift) => shift.id);
    const events = shiftIds.length
      ? await tx
          .select()
          .from(attendanceEvent)
          .where(inArray(attendanceEvent.shiftId, shiftIds))
          .orderBy(asc(attendanceEvent.occurredAt))
      : [];
    const corrections = shiftIds.length
      ? await tx
          .select()
          .from(attendanceRequest)
          .where(
            and(
              inArray(attendanceRequest.shiftId, shiftIds),
              eq(attendanceRequest.kind, 'correction'),
              eq(attendanceRequest.status, 'approved'),
            ),
          )
          .orderBy(desc(attendanceRequest.reviewedAt))
      : [];
    const eventsOf = new Map<string, typeof events>();
    for (const event of events) {
      const own = eventsOf.get(event.shiftId) ?? [];
      own.push(event);
      eventsOf.set(event.shiftId, own);
    }
    for (const shiftId of shiftIds) {
      const timeline =
        corrections.find((item) => item.shiftId === shiftId)?.correctedEvents ??
        (eventsOf.get(shiftId) ?? []).map((event) => ({
          action: event.action,
          occurredAt: event.occurredAt.toISOString(),
        }));
      if (!timeline.length) continue;
      const otherStart = new Date(timeline[0].occurredAt);
      const otherEnd =
        timeline.at(-1)!.action === 'clockOut'
          ? new Date(timeline.at(-1)!.occurredAt)
          : new Date();
      if (start < otherEnd && end > otherStart)
        throw conflictError('overlappingAttendance');
    }
  }

  private async proposedLeave(
    tx: Transaction,
    actor: AttendanceActor,
    employee: typeof attendanceEmployee.$inferSelect,
    dto: Pick<CreateAttendanceRequestDto, 'leaveCaseId' | 'leaveTypeId'>,
    interval: { startsAt: Date; endsAt: Date },
  ) {
    await this.assertRequestPayrollUnlocked(tx, {
      kind: 'leave',
      organizationId: actor.organizationId,
      employeeId: employee.id,
      shiftId: null,
      ...interval,
    });
    if (!dto.leaveTypeId) throw badRequestError('leavePolicyRequired');
    const [policy] = await tx
      .select()
      .from(attendanceLeaveType)
      .where(
        and(
          eq(attendanceLeaveType.id, dto.leaveTypeId),
          eq(attendanceLeaveType.organizationId, actor.organizationId),
          eq(attendanceLeaveType.enabled, true),
        ),
      );
    if (!policy) throw badRequestError('leavePolicyRequired');
    if (
      !isEventLeave(policy.statutoryKind) &&
      !isMedicalLeave(policy.statutoryKind) &&
      leaveYear(interval.startsAt) !==
        leaveYear(new Date(interval.endsAt.getTime() - 1))
    )
      throw badRequestError('splitLeaveByYear');
    const [overlap] = await tx
      .select({ id: attendanceRequest.id })
      .from(attendanceRequest)
      .where(
        and(
          eq(attendanceRequest.employeeId, employee.id),
          eq(attendanceRequest.kind, 'leave'),
          inArray(attendanceRequest.status, blockingRequestStatuses),
          lt(attendanceRequest.startsAt, interval.endsAt),
          sql`${attendanceRequest.endsAt} > ${interval.startsAt}`,
        ),
      )
      .limit(1);
    if (overlap) throw conflictError('overlappingLeave');
    if (
      isEventLeave(policy.statutoryKind) &&
      (dto.leaveCaseId || isChildLeave(policy.statutoryKind))
    ) {
      const leaveCase = await matchLeaveCase(
        tx,
        actor.organizationId,
        employee.id,
        policy.id,
        dto.leaveCaseId,
        interval.startsAt,
        interval.endsAt,
      );
      await assertCaseNotReturned(tx, policy.statutoryKind, leaveCase.id);
    } else if (dto.leaveCaseId) throw badRequestError('invalidLeaveCase');
    const { minutes } = await this.requestedLeave(tx, employee, policy, {
      id: 'proposed',
      ...interval,
    });
    return { policy, minutes };
  }

  private async requestedLeave(
    tx: Transaction,
    employee: typeof attendanceEmployee.$inferSelect,
    policy: typeof attendanceLeaveType.$inferSelect,
    leave: { id: string; startsAt: Date; endsAt: Date },
  ) {
    if (
      isMedicalLeave(policy.statutoryKind) &&
      leave.endsAt.getTime() - leave.startsAt.getTime() > MAX_MEDICAL_LEAVE_MS
    )
      throw badRequestError('medicalLeaveInterval');
    const medical = isMedicalLeave(policy.statutoryKind)
      ? await loadMedicalLedger(tx, employee, {
          ...leave,
          kind: policy.statutoryKind,
        })
      : null;
    if (policy.statutoryKind === 'parental' && parentalPeriodTooShort(leave))
      throw badRequestError('parentalPeriodTooShort');
    const hours = medical ? await loadOneEmployeeHours(tx, employee) : null;
    const minutes = medical
      ? Math.ceil(
          medical.segments
            .filter((segment) => segment.requestId === leave.id)
            .reduce(
              (sum, segment) =>
                sum +
                (segment.units *
                  weeklyMinutesAt(
                    hours!,
                    platformMonthStart(segment.year, 0),
                  )) /
                  5,
              0,
            ),
        )
      : isCalendarLeave(policy.statutoryKind)
        ? calendarLeaveMinutes(leave.startsAt, leave.endsAt)
        : await (
            policy.statutoryKind === 'childcare'
              ? childcareLeaveMinutes
              : leaveMinutes
          )(tx, employee.id, leave.startsAt, leave.endsAt);
    if (!minutes) throw badRequestError('leaveOutsideShift');
    // 這些日子本來就免出勤且工資照給（勞基法 §39），用特休抵等於少一天假
    // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=39
    if (
      policy.statutoryKind === 'annual' &&
      (await coversDayOffShift(tx, employee.id, leave.startsAt, leave.endsAt))
    )
      throw badRequestError('annualLeaveOnDayOff');
    return { medical, minutes };
  }

  private async approveLeave(
    tx: Transaction,
    actor: AttendanceActor,
    request: AttendanceRequestRow,
    dto: ReviewAttendanceRequestDto,
  ) {
    const [policy] = await tx
      .select()
      .from(attendanceLeaveType)
      .where(eq(attendanceLeaveType.id, request.leaveTypeId!));
    if (!policy || !policy.enabled)
      throw badRequestError('leavePolicyRequired');
    const [employee] = await tx
      .select()
      .from(attendanceEmployee)
      .where(eq(attendanceEmployee.id, request.employeeId));
    const { medical, minutes } = await this.requestedLeave(
      tx,
      employee,
      policy,
      request,
    );
    const paidPercent = isEventLeave(policy.statutoryKind)
      ? await this.approveEventLeave(tx, actor, policy, request, minutes, dto)
      : effectivePaidPercent(policy.statutoryKind, policy.paidPercent);
    await tx
      .update(attendanceRequest)
      .set({ leaveMinutes: minutes, paidPercent })
      .where(eq(attendanceRequest.id, request.id));
    if (medical) {
      this.assertMedicalQuota(policy, request, medical, dto);
      await writeAudit(tx, actor, 'leave.medicalReview', request.id, {
        medicalCertified: dto.medicalCertified ?? false,
      });
    } else if (hasStatutoryQuota(policy.statutoryKind))
      await this.assertStatutoryQuota(tx, employee, policy, request, minutes);
    else if (policy.statutoryKind === 'jobSearch')
      await this.assertJobSearchQuota(tx, employee, policy, request, minutes);
    if (policy.requiresBalance)
      await this.consumeLeaveBalance(tx, actor, policy, request, minutes);
  }

  private async approveEventLeave(
    tx: Transaction,
    actor: AttendanceActor,
    policy: typeof attendanceLeaveType.$inferSelect,
    request: AttendanceRequestRow,
    minutes: number,
    dto: ReviewAttendanceRequestDto,
  ) {
    const granted =
      !request.leaveCaseId &&
      dto.leaveCase &&
      isAuthorized(actor.role, { leaveCase: ['create'] })
        ? await this.leaves.insertLeaveCase(tx, actor, {
            ...dto.leaveCase,
            employeeId: request.employeeId,
            leaveTypeId: policy.id,
            reason: request.reason,
          })
        : null;
    if (!granted && !request.leaveCaseId)
      throw badRequestError('leaveCaseGrantRequired');
    if (granted)
      await tx
        .update(attendanceRequest)
        .set({ leaveCaseId: granted.id })
        .where(eq(attendanceRequest.id, request.id));
    const leaveCase = await matchLeaveCase(
      tx,
      actor.organizationId,
      request.employeeId,
      policy.id,
      granted?.id ?? request.leaveCaseId,
      request.startsAt,
      request.endsAt,
    );
    const usedMinutes = await leaveCaseUsage(tx, leaveCase.id);
    if (usedMinutes + minutes > leaveCase.grantedMinutes)
      throw conflictError('insufficientLeaveBalance');
    await assertCaseNotReturned(tx, policy.statutoryKind, leaveCase.id);
    if (isChildLeave(policy.statutoryKind)) {
      const { cases, records } = await loadChildLeaves(
        tx,
        actor.organizationId,
        request.employeeId,
      );
      if (cases.some((item) => !item.childId))
        throw conflictError('parentalChildUnassigned');
      const errors = parentalLeaveErrors(
        [
          ...records,
          {
            ...request,
            kind: policy.statutoryKind,
            leaveCaseId: leaveCase.id,
            leaveMinutes: minutes,
          },
        ],
        cases,
      );
      if (errors.length) throw conflictError(errors[0]);
    }
    return leaveCase.paidPercent;
  }

  private assertMedicalQuota(
    policy: typeof attendanceLeaveType.$inferSelect,
    request: AttendanceRequestRow,
    medical: Awaited<ReturnType<typeof loadMedicalLedger>>,
    dto: ReviewAttendanceRequestDto,
  ) {
    if (
      requiresMedicalCertificate(policy.statutoryKind) &&
      !dto.medicalCertified
    )
      throw badRequestError('medicalCertificateRequired');
    if (policy.statutoryKind === 'menstrual') {
      const day = platformDateString(request.startsAt);
      if (
        day !== platformDateString(new Date(request.endsAt.getTime() - 1)) ||
        medical.records.some(
          (item) =>
            item.kind === 'menstrual' &&
            platformDateString(item.startsAt).slice(0, 7) === day.slice(0, 7) &&
            platformDateString(item.startsAt) !== day,
        )
      )
        throw badRequestError('menstrualDayLimit');
      const units = medical.segments
        .filter(
          (segment) =>
            segment.kind === 'menstrual' &&
            platformDateString(new Date(segment.start)) === day,
        )
        .reduce((sum, segment) => sum + segment.units, 0);
      if (units > 1 + 1e-9) throw conflictError('insufficientLeaveBalance');
    } else {
      const affectedYears = new Set(
        medical.segments
          .filter((segment) => segment.requestId === request.id)
          .map((segment) => segment.year),
      );
      const sharedYears = new Set(
        [...affectedYears].flatMap((year) => [year, year + 1]),
      );
      for (const year of sharedYears) {
        const usage = medical.years.get(year);
        if (
          (policy.statutoryKind === 'sick' &&
            affectedYears.has(year) &&
            (usage?.ordinary ?? 0) > 30 + 1e-9) ||
          (usage?.shared ?? 0) + (medical.years.get(year - 1)?.shared ?? 0) >
            365 + 1e-9
        )
          throw conflictError('insufficientLeaveBalance');
      }
    }
  }

  private async assertJobSearchQuota(
    tx: Transaction,
    employee: typeof attendanceEmployee.$inferSelect,
    policy: typeof attendanceLeaveType.$inferSelect,
    request: AttendanceRequestRow,
    minutes: number,
  ) {
    const weekStart = new Date(
      weekStartOfDate(platformDateString(request.startsAt)) -
        PLATFORM_UTC_OFFSET_MS,
    );
    const weekEnd = new Date(weekStart.getTime() + 7 * DAY_MS);
    if (
      !employee.terminationNoticedAt ||
      !employee.terminatedAt ||
      !employee.terminationReason ||
      !NOTICE_TERMINATION_REASONS.includes(employee.terminationReason) ||
      request.startsAt < employee.terminationNoticedAt ||
      request.endsAt > employee.terminatedAt ||
      request.endsAt > weekEnd
    )
      throw badRequestError('jobSearchLeaveInvalid');
    const [{ used }] = await tx
      .select({
        used: sql<number>`coalesce(sum(${attendanceRequest.leaveMinutes}), 0)::integer`,
      })
      .from(attendanceRequest)
      .where(
        and(
          eq(attendanceRequest.employeeId, employee.id),
          eq(attendanceRequest.leaveTypeId, policy.id),
          ne(attendanceRequest.id, request.id),
          inArray(attendanceRequest.status, countedRequestStatuses),
          sql`${attendanceRequest.startsAt} >= ${weekStart}`,
          lt(attendanceRequest.startsAt, weekEnd),
        ),
      );
    const hours = await loadOneEmployeeHours(tx, employee);
    const weeklyLimit = Math.ceil(
      (JOB_SEARCH_DAYS_PER_WEEK *
        480 *
        Math.min(weeklyMinutesAt(hours, request.startsAt), 2400)) /
        2400,
    );
    if (used + minutes > weeklyLimit)
      throw conflictError('insufficientLeaveBalance');
  }

  private async assertStatutoryQuota(
    tx: Transaction,
    employee: typeof attendanceEmployee.$inferSelect,
    policy: typeof attendanceLeaveType.$inferSelect,
    request: AttendanceRequestRow,
    minutes: number,
  ) {
    const checked =
      policy.statutoryKind === 'familyCare'
        ? [policy, { ...policy, statutoryKind: 'personal' as const }]
        : [policy];
    const hours = await loadOneEmployeeHours(tx, employee);
    const periods = checked.map((item) =>
      statutoryLeavePeriod(
        item.statutoryKind,
        employee.hiredAt,
        request.startsAt,
        weeklyMinutesOf(hours),
      ),
    );
    const preloaded = periods.every((period) => period)
      ? {
          policies: await tx
            .select()
            .from(attendanceLeaveType)
            .where(
              eq(attendanceLeaveType.organizationId, employee.organizationId),
            ),
          records: await countedLeaves(
            tx,
            employee.id,
            // 特休遞延要從到職逐期結轉，只抓當期會少算上期結轉進來的時數
            policy.statutoryKind === 'annual'
              ? anniversary(employee.hiredAt, 6)
              : new Date(
                  Math.min(...periods.map((period) => period!.start.getTime())),
                ),
            new Date(
              Math.max(...periods.map((period) => period!.end.getTime())),
            ),
          ),
        }
      : undefined;
    const balance = await statutoryBalance(
      tx,
      employee,
      policy,
      request.startsAt,
      { ...preloaded, hours },
    );
    if (
      !balance ||
      request.endsAt > balance.endsAt ||
      balance.usedMinutes + minutes > balance.grantedMinutes
    )
      throw conflictError('insufficientLeaveBalance');
    if (policy.statutoryKind === 'familyCare') {
      const shared = await statutoryBalance(
        tx,
        employee,
        checked[1],
        request.startsAt,
        { ...preloaded, hours },
      );
      if (!shared || shared.usedMinutes + minutes > shared.grantedMinutes)
        throw conflictError('insufficientLeaveBalance');
    }
  }

  private async consumeLeaveBalance(
    tx: Transaction,
    actor: AttendanceActor,
    policy: typeof attendanceLeaveType.$inferSelect,
    request: AttendanceRequestRow,
    minutes: number,
  ) {
    const balance = await leaveBalanceRow(
      tx,
      request.employeeId,
      policy.id,
      request.startsAt,
    );
    if (!balance || balance.grantedMinutes - balance.usedMinutes < minutes)
      throw conflictError('insufficientLeaveBalance');
    await tx
      .update(attendanceLeaveBalance)
      .set({ usedMinutes: balance.usedMinutes + minutes })
      .where(eq(attendanceLeaveBalance.id, balance.id));
    await writeAudit(tx, actor, 'leave.consume', balance.id, {
      requestId: request.id,
      minutes,
    });
  }

  private async withdrawShiftChange(
    tx: Transaction,
    actor: AttendanceActor,
    request: AttendanceRequestRow,
  ) {
    // 已核准讓出、還沒人接手的班仍是自己的，收回不用再審
    if (request.kind === 'release' && request.status === 'approved') {
      const rejected = await closeOpenShift(tx, actor, request.openShiftId!);
      await writeAudit(tx, actor, 'request.withdraw', request.id, {
        status: 'cancelled',
      });
      return rejected;
    }
    if (!pendingShiftChangeStatuses.some((status) => status === request.status))
      throw conflictError('requestAlreadyReviewed');
    await tx
      .update(attendanceRequest)
      .set({ status: 'withdrawn' })
      .where(eq(attendanceRequest.id, request.id));
    await writeAudit(tx, actor, 'request.withdraw', request.id, {
      status: 'withdrawn',
    });
    return [];
  }

  async withdraw(actor: AttendanceActor, id: string) {
    let rejectedClaims: AttendanceRequestRow[] = [];
    const cancellation = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await requireEmployee(actor, tx);
      const [row] = await tx
        .select()
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.id, id),
            eq(attendanceRequest.organizationId, actor.organizationId),
            or(
              eq(attendanceRequest.employeeId, employee.id),
              eq(attendanceRequest.counterpartEmployeeId, employee.id),
            ),
          ),
        );
      if (!row) throw notFoundError();
      if (isShiftChange(row.kind)) {
        rejectedClaims = await this.withdrawShiftChange(tx, actor, row);
        return null;
      }
      await assertNoParentalReturn(tx, row.id);
      if (
        row.status !== 'pending' &&
        (row.status !== 'approved' || row.kind === 'correction')
      )
        throw conflictError('requestAlreadyReviewed');
      if (row.kind === 'overtime' && row.status === 'approved') {
        await assertOvertimeNotStarted(tx, row);
        if (row.revocationStatus === 'pending')
          throw conflictError('overtimeRevocationPending');
      }
      const status =
        row.status === 'approved'
          ? ('cancellationPending' as const)
          : ('withdrawn' as const);
      await tx
        .update(attendanceRequest)
        .set({ status })
        .where(eq(attendanceRequest.id, id));
      await writeAudit(tx, actor, 'request.withdraw', id, { status });
      return status === 'cancellationPending' ? row : null;
    });
    if (cancellation)
      this.notifySubmitted(cancellation, cancellationKindOf(cancellation));
    for (const claim of rejectedClaims)
      this.notifyReviewed(actor, claim, 'claim', 'rejected');
    return { id };
  }

  async requestOvertimeRevocation(
    actor: AttendanceActor,
    id: string,
    { reason }: RequestOvertimeRevocationDto,
  ) {
    const request = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [row] = await tx
        .select({
          request: attendanceRequest,
          userId: attendanceEmployee.userId,
        })
        .from(attendanceRequest)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceRequest.employeeId),
        )
        .where(
          and(
            eq(attendanceRequest.id, id),
            eq(attendanceRequest.organizationId, actor.organizationId),
            eq(attendanceRequest.kind, 'overtime'),
          ),
        );
      if (!row) throw notFoundError();
      await assertIndependentReview(tx, actor, 'attendanceRequest', [
        row.userId,
      ]);
      if (row.request.status !== 'approved')
        throw conflictError('requestAlreadyReviewed');
      if (row.request.revocationStatus === 'pending')
        throw conflictError('overtimeRevocationPending');
      await assertOvertimeNotStarted(tx, row.request);
      await this.assertRequestPayrollUnlocked(tx, row.request);
      await tx
        .update(attendanceRequest)
        .set({
          revocationStatus: 'pending',
          revocationReason: reason,
          revocationRequestedBy: actor.userId,
        })
        .where(eq(attendanceRequest.id, id));
      await writeAudit(tx, actor, 'overtime.revocationRequest', id, {
        revocationReason: reason,
      });
      return row.request;
    });
    this.events.emit(OVERTIME_REVOCATION_REQUESTED_EVENT, {
      organizationId: request.organizationId,
      employeeId: request.employeeId,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      requesterUserId: actor.userId,
      reason,
    } satisfies OvertimeRevocationRequestedEvent);
    return { id };
  }

  async reviewOvertimeRevocation(
    actor: AttendanceActor,
    id: string,
    { status }: ReviewOvertimeRevocationDto,
  ) {
    const request = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await requireEmployee(actor, tx);
      const [row] = await tx
        .select()
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.id, id),
            eq(attendanceRequest.organizationId, actor.organizationId),
            eq(attendanceRequest.employeeId, employee.id),
          ),
        );
      if (!row) throw notFoundError();
      if (row.status !== 'approved' || row.revocationStatus !== 'pending')
        throw conflictError('requestAlreadyReviewed');
      if (status === 'approved') {
        await assertOvertimeNotStarted(tx, row);
        await this.assertRequestPayrollUnlocked(tx, row);
      }
      await tx
        .update(attendanceRequest)
        .set({
          revocationStatus: status,
          status: status === 'approved' ? 'cancelled' : 'approved',
        })
        .where(eq(attendanceRequest.id, id));
      await writeAudit(tx, actor, 'overtime.revocationReview', id, {
        revocationStatus: status,
      });
      return row;
    });
    this.events.emit(OVERTIME_REVOCATION_REVIEWED_EVENT, {
      organizationId: request.organizationId,
      employeeId: request.employeeId,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      requesterUserId: request.revocationRequestedBy!,
      status,
    } satisfies OvertimeRevocationReviewedEvent);
    return { id };
  }
}
