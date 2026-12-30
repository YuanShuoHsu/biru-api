import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  max,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  attendanceOpenShift,
  attendanceRequest,
  attendanceShift,
  attendanceShiftDraft,
  statutoryHoliday,
} from '../db/schema/attendance.js';
import { team, teamMember } from '../db/schema/organizations.js';
import { payrollStatement } from '../db/schema/payroll.js';
import { user } from '../db/schema/users.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { hourStart } from '../orders/hourly-orders.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  lockOrganization,
  type Transaction,
  writeAudits,
} from './attendance-audit.js';
import {
  type Availability,
  AttendanceAvailabilityService,
} from './attendance-availability.service.js';
import { badRequestError } from './attendance-errors.js';
import {
  blockingRequestStatuses,
  childcareReductionSeconds,
  countedRequestStatuses,
  designatedDayKind,
  intervalWithinPeriods,
  maternalNightWork,
  maternalProtectionPeriods,
  scheduledWorkSeconds,
  weekdayOfDate,
  weekStartOfDate,
  workPermitRequired,
} from './attendance-rules.js';
import { draftFields } from './attendance-shift-drafts.service.js';
import { groupBy } from './attendance-shifts.service.js';
import {
  AttendanceStaffingService,
  platformHourOf,
  staffHours,
  withLeaves,
} from './attendance-staffing.service.js';
import {
  autoSchedule,
  type HourRange,
  NORMAL_DAILY_WORK_SECONDS,
  NORMAL_WEEKLY_WORK_SECONDS,
  type ScheduleCandidate,
  shiftOfHours,
  type StaffShortfall,
} from './auto-schedule.js';
import type { GenerateAttendanceShiftDraftsDto } from './dto/attendance-shift-draft.dto.js';
import type { AttendanceStaffingForecastResponseDto } from './dto/attendance-staffing-forecast.dto.js';
import { employeePlanViolation, type PlanShift } from './employee-plan.js';
import { loadAgreedHolidays } from './holiday-substitutes.js';
import { loadPlannedOvertimeInputs } from './overtime-limit.js';
import { scheduledBreaks } from './shift-intervals.js';
import { loadSiblingEmployees } from './sibling-stores.js';

type ForecastHour =
  AttendanceStaffingForecastResponseDto['days'][number]['hours'][number];

type StaffSupply = ReturnType<typeof staffHours>;

interface BookedShift extends PlanShift {
  employeeId: string;
  teamId: string | null;
}

const NEARBY_WEEKS_MS = 14 * DAY_MS;

const dateOfHour = (hour: number) =>
  platformDateString(new Date(hourStart(hour)));

const clockTime = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

const slotsOn = ({ weekly, exceptions }: Availability, date: string) => {
  const onDate = exceptions.filter((slot) => slot.date === date);
  return onDate.length
    ? onDate
    : weekly.filter(({ weekday }) => weekday === weekdayOfDate(date));
};

export const isAvailableAt = (availability: Availability, hour: number) =>
  slotsOn(availability, dateOfHour(hour)).some(
    ({ startTime, endTime }) =>
      startTime !== null &&
      endTime !== null &&
      startTime <= clockTime(hour % 24) &&
      endTime >= clockTime((hour % 24) + 1),
  );

export const staffShortfalls = (
  hours: ForecastHour[],
  supply: StaffSupply,
): StaffShortfall[] =>
  hours.flatMap(({ startsAt, requiredStaff, teams }) => {
    const hour = platformHourOf(startsAt.getTime());
    const teamStaff = teams.map(({ teamId, staff }) => ({
      teamId,
      staff,
      scheduled: supply.byTeam.get(`${teamId}:${hour}`) ?? 0,
    }));
    let withoutTeam =
      (supply.total.get(hour) ?? 0) -
      teamStaff.reduce((total, { scheduled }) => total + scheduled, 0);
    const cover = (missing: number) => {
      const covered = Math.min(Math.max(0, missing), withoutTeam);
      withoutTeam -= covered;
      return missing - covered;
    };
    const unassigned = cover(
      requiredStaff - teamStaff.reduce((total, { staff }) => total + staff, 0),
    );
    return [
      ...teamStaff.map(({ teamId, staff, scheduled }) => ({
        teamId,
        hour,
        missing: cover(staff - scheduled),
      })),
      { teamId: null, hour, missing: unassigned },
    ];
  });

@Injectable()
export class AttendanceAutoScheduleService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly staffing: AttendanceStaffingService,
    private readonly availability: AttendanceAvailabilityService,
  ) {}

  async generate(
    actor: AttendanceActor,
    { week, dryRun = false }: GenerateAttendanceShiftDraftsDto,
  ) {
    const { days } = await this.staffing.forecast(actor, { week });
    const openHours = days.flatMap(({ hours }) => hours);
    const now = Date.now();
    const upcoming = openHours.filter(
      ({ startsAt }) => startsAt.getTime() >= now,
    );
    const weekStartsAt = new Date(`${week}T00:00:00+08:00`);
    const range = {
      from: openHours[0]?.startsAt ?? weekStartsAt,
      to: new Date(
        Math.max(
          weekStartsAt.getTime() + 7 * DAY_MS,
          (openHours.at(-1)?.startsAt.getTime() ?? 0) + 1,
        ),
      ),
    };

    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const { candidates, shortfalls, withoutAvailability } =
        await this.prepare(tx, actor, upcoming, range);
      const { planned, unfilled } = autoSchedule(shortfalls, candidates);

      const teamNames = new Map(
        openHours.flatMap(({ teams }) =>
          teams.map(({ teamId, teamName }) => [teamId, teamName] as const),
        ),
      );
      const employeeNames = new Map(
        candidates.map(({ id, name }) => [id, name] as const),
      );
      const draftOf = ({ teamId, ...hours }: HourRange) => {
        const { startsAt, endsAt } = shiftOfHours(hours);
        return {
          id: randomUUID() as string,
          teamId,
          startsAt,
          endsAt,
        };
      };
      const created = planned.map(({ employeeId, ...hours }) => ({
        ...draftOf(hours),
        employeeId,
        dayKind: 'workday' as const,
      }));
      const shortStaffed = unfilled.map((hours) => ({
        ...draftOf(hours),
        employeeId: null,
        dayKind: null,
      }));

      if (!dryRun) {
        await this.deleteShortStaffedDrafts(tx, actor, range);
        const drafts = [...created, ...shortStaffed];
        if (drafts.length) {
          await tx.insert(attendanceShiftDraft).values(
            drafts.map((draft) => ({
              ...draft,
              organizationId: actor.organizationId,
            })),
          );
          await writeAudits(
            tx,
            actor,
            'shiftDraft.create',
            drafts.map((draft) => ({
              resourceId: draft.id,
              changes: draftFields(draft),
            })),
          );
        }
      }

      const summaryOf = ({
        id,
        teamId,
        startsAt,
        endsAt,
      }: ReturnType<typeof draftOf>) => ({
        ...(!dryRun && { id }),
        teamId,
        teamName: teamId && (teamNames.get(teamId) ?? null),
        startsAt,
        endsAt,
      });
      return {
        created: created.map((draft) => ({
          ...summaryOf(draft),
          employeeId: draft.employeeId,
          employeeName: employeeNames.get(draft.employeeId)!,
        })),
        shortStaffed: shortStaffed.map(summaryOf),
        withoutAvailability,
      };
    });
  }

  private async deleteShortStaffedDrafts(
    tx: Transaction,
    actor: AttendanceActor,
    { from, to }: { from: Date; to: Date },
  ) {
    const drafts = await tx
      .select()
      .from(attendanceShiftDraft)
      .where(
        and(
          eq(attendanceShiftDraft.organizationId, actor.organizationId),
          isNull(attendanceShiftDraft.employeeId),
          gte(attendanceShiftDraft.startsAt, from),
          lt(attendanceShiftDraft.startsAt, to),
        ),
      )
      .for('update');
    if (!drafts.length) return;
    await startDeletedRecordBatch(tx);
    await tx.delete(attendanceShiftDraft).where(
      inArray(
        attendanceShiftDraft.id,
        drafts.map(({ id }) => id),
      ),
    );
    await writeAudits(
      tx,
      actor,
      'shiftDraft.delete',
      drafts.map((draft) => ({
        resourceId: draft.id,
        changes: draftFields(draft),
      })),
    );
  }

  private async prepare(
    tx: Transaction,
    actor: AttendanceActor,
    upcoming: ForecastHour[],
    range: { from: Date; to: Date },
  ) {
    const { organizationId } = actor;
    const nearbyFrom = new Date(range.from.getTime() - NEARBY_WEEKS_MS);
    const nearbyTo = new Date(range.to.getTime() + NEARBY_WEEKS_MS);
    const dates = [
      ...new Set(upcoming.map(({ startsAt }) => platformDateString(startsAt))),
    ];
    const employees = await tx
      .select({ employee: attendanceEmployee, name: user.name })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.organizationId, organizationId),
          lt(attendanceEmployee.hiredAt, range.to),
          or(
            isNull(attendanceEmployee.terminatedAt),
            gt(attendanceEmployee.terminatedAt, range.from),
          ),
        ),
      )
      .orderBy(asc(user.name), asc(attendanceEmployee.id));
    const employeeIds = employees.map(({ employee }) => employee.id);

    const siblings = employeeIds.length
      ? await loadSiblingEmployees(tx, employeeIds)
      : [];
    const shiftColumns = {
      id: attendanceShift.id,
      organizationId: attendanceShift.organizationId,
      employeeId: attendanceShift.employeeId,
      teamId: attendanceShift.teamId,
      startsAt: attendanceShift.startsAt,
      endsAt: attendanceShift.endsAt,
      breaks: attendanceShift.breaks,
      paidBreak: attendanceShift.paidBreak,
      dayKind: attendanceShift.dayKind,
    };
    const shiftRows = await tx
      .select(shiftColumns)
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.organizationId, organizationId),
          ne(attendanceShift.status, 'cancelled'),
          gt(attendanceShift.endsAt, nearbyFrom),
          lt(attendanceShift.startsAt, nearbyTo),
        ),
      );
    const siblingShifts = siblings.length
      ? await tx
          .select(shiftColumns)
          .from(attendanceShift)
          .where(
            and(
              inArray(
                attendanceShift.employeeId,
                siblings.map(({ employeeId }) => employeeId),
              ),
              ne(attendanceShift.status, 'cancelled'),
              gt(attendanceShift.endsAt, nearbyFrom),
              lt(attendanceShift.startsAt, nearbyTo),
            ),
          )
      : [];
    const draftRows = await tx
      .select()
      .from(attendanceShiftDraft)
      .where(
        and(
          eq(attendanceShiftDraft.organizationId, organizationId),
          gt(attendanceShiftDraft.endsAt, nearbyFrom),
          lt(attendanceShiftDraft.startsAt, nearbyTo),
        ),
      );
    const drafts = draftRows.flatMap(
      ({ employeeId, dayKind, ...draft }): BookedShift[] => {
        if (!employeeId) return [];
        const employee = employees.find(
          (row) => row.employee.id === employeeId,
        )?.employee;
        return [
          {
            id: draft.id,
            employeeId,
            teamId: draft.teamId,
            startsAt: draft.startsAt,
            endsAt: draft.endsAt,
            breaks: scheduledBreaks(draft),
            paidBreak: false,
            dayKind:
              dayKind ??
              (employee &&
                designatedDayKind(
                  employee,
                  weekdayOfDate(platformDateString(draft.startsAt)),
                )) ??
              'workday',
          },
        ];
      },
    );
    const booked: BookedShift[] = [...shiftRows, ...drafts];
    // 已開放認領的時段正在等人接，重排時不再當成缺人
    const openGaps = (
      await tx
        .select()
        .from(attendanceOpenShift)
        .where(
          and(
            eq(attendanceOpenShift.organizationId, organizationId),
            eq(attendanceOpenShift.status, 'open'),
            isNull(attendanceOpenShift.shiftId),
            gt(attendanceOpenShift.endsAt, nearbyFrom),
            lt(attendanceOpenShift.startsAt, nearbyTo),
          ),
        )
    ).map(({ id, teamId, startsAt, endsAt }): BookedShift => ({
      id,
      employeeId: '',
      teamId,
      startsAt,
      endsAt,
      breaks: scheduledBreaks({ startsAt, endsAt }),
      paidBreak: false,
      dayKind: 'workday',
    }));

    const requests = employeeIds.length
      ? await tx
          .select()
          .from(attendanceRequest)
          .where(
            and(
              inArray(attendanceRequest.employeeId, [
                ...employeeIds,
                ...siblings
                  .filter(({ sameEmployer }) => sameEmployer)
                  .map(({ employeeId }) => employeeId),
              ]),
              or(
                and(
                  eq(attendanceRequest.kind, 'leave'),
                  inArray(attendanceRequest.status, blockingRequestStatuses),
                  gt(attendanceRequest.endsAt, nearbyFrom),
                  lt(attendanceRequest.startsAt, nearbyTo),
                ),
                and(
                  eq(attendanceRequest.kind, 'overtime'),
                  inArray(attendanceRequest.status, countedRequestStatuses),
                  sql`(${attendanceRequest.emergency} ->> 'makeupStartsAt')::timestamptz < ${range.to}`,
                  sql`(${attendanceRequest.emergency} ->> 'makeupEndsAt')::timestamptz > ${range.from}`,
                ),
              ),
            ),
          )
      : [];
    const leaves = requests.filter(({ kind }) => kind === 'leave');
    const shortfalls = staffShortfalls(
      upcoming,
      staffHours(
        withLeaves(
          [...booked, ...openGaps],
          leaves.filter(({ status }) =>
            countedRequestStatuses.some((counted) => counted === status),
          ),
        ),
      ),
    );

    const availability = employeeIds.length
      ? await this.availability.load(tx, employeeIds)
      : [];
    const hasAvailability = (index: number) =>
      dates.some((date) =>
        slotsOn(availability[index], date).some(({ startTime }) => startTime),
      );
    const withoutAvailability = employees
      .filter((_, index) => !hasAvailability(index))
      .map(({ employee, name }) => ({
        employeeId: employee.id,
        employeeName: name,
      }));
    const schedulable = employees
      .map((row, index) => ({ ...row, availability: availability[index] }))
      .filter((_, index) => hasAvailability(index));
    if (!schedulable.length)
      return {
        candidates: [],
        shortfalls,
        withoutAvailability: dates.length ? withoutAvailability : [],
      };

    const schedulableIds = schedulable.map(({ employee }) => employee.id);
    const years = [...new Set(dates.map((date) => date.slice(0, 4)))];
    const holidays = (
      await tx
        .select({ date: statutoryHoliday.date })
        .from(statutoryHoliday)
        .where(
          and(
            gte(statutoryHoliday.date, `${years[0]}-01-01`),
            lte(statutoryHoliday.date, `${years.at(-1)}-12-31`),
          ),
        )
    ).map(({ date }) => date);
    if (years.some((year) => !holidays.some((date) => date.startsWith(year))))
      throw badRequestError('holidayCalendarMissing');
    const agreedHolidays = await loadAgreedHolidays(
      tx,
      schedulable.map(({ employee }) => employee),
      platformDateString(nearbyFrom),
      platformDateString(nearbyTo),
    );
    const memberships = await tx
      .select({ teamId: teamMember.teamId, userId: teamMember.userId })
      .from(teamMember)
      .innerJoin(team, eq(team.id, teamMember.teamId))
      .where(eq(team.organizationId, organizationId));
    const paidMonths = await tx
      .select({
        employeeId: payrollStatement.employeeId,
        month: max(payrollStatement.month),
      })
      .from(payrollStatement)
      .where(
        and(
          eq(payrollStatement.organizationId, organizationId),
          eq(payrollStatement.status, 'published'),
          inArray(payrollStatement.employeeId, schedulableIds),
        ),
      )
      .groupBy(payrollStatement.employeeId);
    const months = new Set(dates.map((date) => date.slice(0, 7)));
    const openHours = upcoming.map(({ startsAt }) =>
      platformHourOf(startsAt.getTime()),
    );
    const bookedByEmployee = groupBy(booked, ({ employeeId }) => employeeId);
    const draftsByEmployee = groupBy(drafts, ({ employeeId }) => employeeId);

    const candidates: (ScheduleCandidate & { name: string })[] = [];
    for (const { employee, name, availability: slots } of schedulable) {
      const shiftsElsewhere = (sameEmployer: boolean) =>
        siblingShifts.filter((shift) =>
          siblings.some(
            (sibling) =>
              sibling.ownId === employee.id &&
              sibling.employeeId === shift.employeeId &&
              sibling.sameEmployer === sameEmployer,
          ),
        );
      const existing = [
        ...(bookedByEmployee.get(employee.id) ?? []),
        ...shiftsElsewhere(true),
      ];
      const relatedIds = [
        employee.id,
        ...siblings
          .filter(({ ownId }) => ownId === employee.id)
          .map(({ employeeId }) => employeeId),
      ];
      const unavailable = [
        ...existing,
        ...leaves.filter(({ employeeId }) => relatedIds.includes(employeeId)),
        ...requests.flatMap(({ employeeId, emergency }) =>
          relatedIds.includes(employeeId) && emergency
            ? [
                {
                  startsAt: new Date(emergency.makeupStartsAt),
                  endsAt: new Date(emergency.makeupEndsAt),
                },
              ]
            : [],
        ),
      ];
      const canWorkAt = (hour: number) => {
        const [startsAt, endsAt] = [
          new Date(hourStart(hour)),
          new Date(hourStart(hour + 1)),
        ];
        return (
          isAvailableAt(slots, hour) &&
          startsAt >= employee.hiredAt &&
          (!employee.terminatedAt || endsAt <= employee.terminatedAt) &&
          !unavailable.some(
            (busy) => busy.startsAt < endsAt && busy.endsAt > startsAt,
          ) &&
          (!workPermitRequired(employee.legalStatus) ||
            intervalWithinPeriods(employee.workPermits, startsAt, endsAt)) &&
          !maternalNightWork(
            [{ start: startsAt.getTime(), end: endsAt.getTime() }],
            maternalProtectionPeriods(employee),
          )
        );
      };
      const paidUntil =
        paidMonths.find(({ employeeId }) => employeeId === employee.id)
          ?.month ?? '';
      const workedDates = new Set(
        existing.map(({ startsAt }) => platformDateString(startsAt)),
      );
      const canStartOn = (date: string) =>
        !workedDates.has(date) &&
        !holidays.includes(date) &&
        !employee.indigenousHolidays.includes(date) &&
        (designatedDayKind(employee, weekdayOfDate(date)) ?? 'workday') ===
          'workday' &&
        date.slice(0, 7) > paidUntil;
      const overtime = await loadPlannedOvertimeInputs(
        tx,
        organizationId,
        employee.id,
        months,
      );
      const plannedOvertime = {
        ...overtime,
        shifts: [
          ...overtime.shifts,
          ...(draftsByEmployee.get(employee.id) ?? []),
        ],
      };
      const assigned: PlanShift[] = [];
      const rejected = new Set<string>();
      const planShiftOf = (hours: HourRange): PlanShift => ({
        id: `${hours.fromHour}-${hours.toHour}`,
        dayKind: 'workday',
        ...shiftOfHours(hours),
      });
      const weeklySeconds = (hour: number) => {
        const monday = weekStartOfDate(dateOfHour(hour));
        return [...existing, ...assigned]
          .filter(
            ({ startsAt }) =>
              weekStartOfDate(platformDateString(startsAt)) === monday,
          )
          .reduce((total, shift) => total + scheduledWorkSeconds(shift), 0);
      };
      const meetsRules = (hours: HourRange) => {
        const date = dateOfHour(hours.fromHour);
        const shift = planShiftOf(hours);
        const seconds = scheduledWorkSeconds(shift);
        return (
          canStartOn(date) &&
          seconds <=
            NORMAL_DAILY_WORK_SECONDS -
              childcareReductionSeconds(
                employee.childcareReductionPeriods,
                date,
              ) &&
          weeklySeconds(hours.fromHour) + seconds <=
            NORMAL_WEEKLY_WORK_SECONDS &&
          !employeePlanViolation({
            employee,
            scheduled: [...assigned, shift],
            existing,
            otherEmployerShifts:
              employee.legalStatus === 'foreignStudent'
                ? shiftsElsewhere(false)
                : [],
            agreedHolidays: agreedHolidays.get(employee.id) ?? [],
            overtime: plannedOvertime,
          })
        );
      };

      candidates.push({
        id: employee.id,
        name,
        teamIds: new Set(
          memberships
            .filter(({ userId }) => userId === employee.userId)
            .map(({ teamId }) => teamId),
        ),
        availableHours: new Set(openHours.filter(canWorkAt)),
        weeklySeconds,
        canWork: (hours) => {
          const { id } = planShiftOf(hours);
          if (rejected.has(id)) return false;
          if (meetsRules(hours)) return true;
          rejected.add(id);
          return false;
        },
        assign: (hours) => {
          assigned.push(planShiftOf(hours));
          workedDates.add(dateOfHour(hours.fromHour));
        },
      });
    }
    return { candidates, shortfalls, withoutAvailability };
  }
}
