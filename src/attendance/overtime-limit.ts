import { and, eq, gt, gte, inArray, lt, ne } from 'drizzle-orm';

import {
  platformDateString,
  platformMonthStart,
} from '../common/constants/timezone.js';
import {
  attendanceRequest,
  attendanceSettings,
  attendanceShift,
  type AttendanceDayKind,
} from '../db/schema/attendance.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { Transaction } from './attendance-audit.js';
import { badRequestError } from './attendance-errors.js';
import {
  blockingRequestStatuses,
  countedRequestStatuses,
  EXTENDED_MONTHLY_OVERTIME_SECONDS,
  EXTENDED_PERIOD_OVERTIME_SECONDS,
  MAX_DAILY_WORK_SECONDS,
  MAX_MONTHLY_OVERTIME_SECONDS,
  MAX_SHIFT_MS,
  OVERTIME_EXTENSION_MONTHS,
  overtimeExtensionPeriodOf,
  scheduledLeaveSeconds,
  scheduledWorkSeconds,
  subtractIntervals,
  totalMs,
  type ScheduledShift,
  type TimeInterval,
} from './attendance-rules.js';

const NORMAL_DAILY_SECONDS = 8 * 3600;

type PlannedShift = ScheduledShift & { id: string; dayKind: AttendanceDayKind };

interface PlannedOvertime {
  shiftId: string | null;
  startsAt: Date;
  endsAt: Date;
}

interface PlannedLeave {
  startsAt: Date;
  endsAt: Date;
}

// §36 III 休息日全數計入；國定假日、特休與平日只計超過 8 小時的部分；§40 例假日不計
const countedOvertimeSeconds = ({
  dayKind,
  seconds,
}: {
  dayKind: AttendanceDayKind;
  seconds: number;
}) =>
  dayKind === 'restDay'
    ? seconds
    : dayKind === 'regularLeave'
      ? 0
      : Math.max(0, seconds - NORMAL_DAILY_SECONDS);

const overtimeOutsideShiftSeconds = (
  shift: { id: string; startsAt: Date; endsAt: Date },
  overtime: PlannedOvertime[],
) => {
  const requested = overtime
    .filter(({ shiftId }) => shiftId === shift.id)
    .reduce<TimeInterval[]>(
      (union, { startsAt, endsAt }) => [
        ...union,
        ...subtractIntervals(
          [{ start: startsAt.getTime(), end: endsAt.getTime() }],
          union,
        ),
      ],
      [],
    );
  return Math.floor(
    totalMs(
      subtractIntervals(requested, [
        { start: shift.startsAt.getTime(), end: shift.endsAt.getTime() },
      ]),
    ) / 1000,
  );
};

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=32
export const plannedShiftSeconds = (
  shift: ScheduledShift & { id: string },
  overtime: PlannedOvertime[],
  leaves: PlannedLeave[],
) =>
  scheduledWorkSeconds(shift) -
  scheduledLeaveSeconds(shift, leaves) +
  overtimeOutsideShiftSeconds(shift, overtime);

export const plannedWorkDays = (
  shifts: PlannedShift[],
  overtime: PlannedOvertime[],
  leaves: PlannedLeave[],
) => {
  const days = new Map<
    string,
    { dayKind: AttendanceDayKind; seconds: number }
  >();
  for (const shift of shifts) {
    const date = platformDateString(shift.startsAt);
    days.set(date, {
      dayKind: shift.dayKind,
      seconds:
        (days.get(date)?.seconds ?? 0) +
        plannedShiftSeconds(shift, overtime, leaves),
    });
  }
  return [...days].map(([date, day]) => ({ date, ...day }));
};

const monthKey = (year: number, monthIndex: number) =>
  platformDateString(platformMonthStart(year, monthIndex)).slice(0, 7);

const monthWindow = (month: string, periods: string[]) => {
  const [year, number] = month.split('-').map(Number);
  const period = overtimeExtensionPeriodOf(periods, year, number - 1);
  const first = period ?? { year, monthIndex: number - 1 };
  return {
    period,
    months: Array.from(
      { length: period ? OVERTIME_EXTENSION_MONTHS : 1 },
      (_, index) => monthKey(first.year, first.monthIndex + index),
    ),
  };
};

export const overtimeBeforeAgreement = (
  days: { date: string; dayKind: AttendanceDayKind; seconds: number }[],
  agreedFrom: string | null,
) =>
  days.some(
    (day) =>
      countedOvertimeSeconds(day) > 0 &&
      (agreedFrom === null || day.date < agreedFrom),
  );

export function overtimeLimitViolation(
  days: { date: string; dayKind: AttendanceDayKind; seconds: number }[],
  { agreedFrom, periods }: { agreedFrom: string | null; periods: string[] },
  months: Iterable<string>,
) {
  const checkedMonths = [...months];
  if (
    overtimeBeforeAgreement(
      days.filter((day) => checkedMonths.includes(day.date.slice(0, 7))),
      agreedFrom,
    )
  )
    return 'overtimeAgreementRequired' as const;
  const byMonth = new Map<string, number>();
  for (const day of days) {
    const month = day.date.slice(0, 7);
    byMonth.set(month, (byMonth.get(month) ?? 0) + countedOvertimeSeconds(day));
  }
  for (const month of checkedMonths) {
    const window = monthWindow(month, periods);
    if (
      (byMonth.get(month) ?? 0) >
      (window.period
        ? EXTENDED_MONTHLY_OVERTIME_SECONDS
        : MAX_MONTHLY_OVERTIME_SECONDS)
    )
      return 'monthlyOvertimeExceeded' as const;
    if (
      window.period &&
      window.months.reduce((sum, key) => sum + (byMonth.get(key) ?? 0), 0) >
        EXTENDED_PERIOD_OVERTIME_SECONDS
    )
      return 'periodOvertimeExceeded' as const;
  }
  return null;
}

export const loadCountedLeaves = (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  employeeIds: string[],
  from: Date,
  to: Date,
) =>
  db
    .select({
      employeeId: attendanceRequest.employeeId,
      startsAt: attendanceRequest.startsAt,
      endsAt: attendanceRequest.endsAt,
    })
    .from(attendanceRequest)
    .where(
      and(
        eq(attendanceRequest.organizationId, organizationId),
        inArray(attendanceRequest.employeeId, employeeIds),
        eq(attendanceRequest.kind, 'leave'),
        inArray(attendanceRequest.status, countedRequestStatuses),
        gt(attendanceRequest.endsAt, from),
        lt(attendanceRequest.startsAt, to),
      ),
    );

export async function loadPlannedOvertimeInputs(
  tx: Transaction,
  organizationId: string,
  employeeId: string,
  months: Iterable<string>,
  excludedShiftId?: string,
) {
  const [settings] = await tx
    .select({
      agreedFrom: attendanceSettings.overtimeAgreedFrom,
      periods: attendanceSettings.overtimeExtensionPeriods,
    })
    .from(attendanceSettings)
    .where(eq(attendanceSettings.organizationId, organizationId));
  const periods = settings?.periods ?? [];
  const agreedFrom = settings?.agreedFrom ?? null;
  const keys = [...months].flatMap(
    (month) => monthWindow(month, periods).months,
  );
  const [firstYear, firstMonth] = keys
    .reduce((min, key) => (key < min ? key : min))
    .split('-')
    .map(Number);
  const [lastYear, lastMonth] = keys
    .reduce((max, key) => (key > max ? key : max))
    .split('-')
    .map(Number);
  const from = platformMonthStart(firstYear, firstMonth - 1);
  const to = platformMonthStart(lastYear, lastMonth);
  const shifts = await tx
    .select({
      id: attendanceShift.id,
      startsAt: attendanceShift.startsAt,
      endsAt: attendanceShift.endsAt,
      breaks: attendanceShift.breaks,
      paidBreak: attendanceShift.paidBreak,
      dayKind: attendanceShift.dayKind,
    })
    .from(attendanceShift)
    .where(
      and(
        eq(attendanceShift.organizationId, organizationId),
        eq(attendanceShift.employeeId, employeeId),
        ne(attendanceShift.status, 'cancelled'),
        excludedShiftId ? ne(attendanceShift.id, excludedShiftId) : undefined,
        gte(attendanceShift.startsAt, from),
        lt(attendanceShift.startsAt, to),
      ),
    );
  const overtime = shifts.length
    ? await tx
        .select({
          shiftId: attendanceRequest.shiftId,
          startsAt: attendanceRequest.startsAt,
          endsAt: attendanceRequest.endsAt,
        })
        .from(attendanceRequest)
        .where(
          and(
            inArray(
              attendanceRequest.shiftId,
              shifts.map(({ id }) => id),
            ),
            eq(attendanceRequest.kind, 'overtime'),
            inArray(attendanceRequest.status, blockingRequestStatuses),
          ),
        )
    : [];
  const leaves = shifts.length
    ? await loadCountedLeaves(
        tx,
        organizationId,
        [employeeId],
        from,
        new Date(to.getTime() + MAX_SHIFT_MS),
      )
    : [];
  return { limits: { agreedFrom, periods }, shifts, overtime, leaves };
}

export async function assertRestoredHoursFit(
  tx: Transaction,
  organizationId: string,
  employeeId: string,
  restored: { startsAt: Date; endsAt: Date },
) {
  const shifts = await tx
    .select({ startsAt: attendanceShift.startsAt })
    .from(attendanceShift)
    .where(
      and(
        eq(attendanceShift.organizationId, organizationId),
        eq(attendanceShift.employeeId, employeeId),
        ne(attendanceShift.status, 'cancelled'),
        lt(attendanceShift.startsAt, restored.endsAt),
        gt(attendanceShift.endsAt, restored.startsAt),
      ),
    );
  if (!shifts.length) return;
  const dates = new Set(
    shifts.map(({ startsAt }) => platformDateString(startsAt)),
  );
  const months = new Set([...dates].map((date) => date.slice(0, 7)));
  const planned = await loadPlannedOvertimeInputs(
    tx,
    organizationId,
    employeeId,
    months,
  );
  const days = plannedWorkDays(
    planned.shifts,
    planned.overtime,
    planned.leaves,
  );
  if (
    days.some(
      ({ date, dayKind, seconds }) =>
        dates.has(date) &&
        dayKind !== 'regularLeave' &&
        seconds > MAX_DAILY_WORK_SECONDS,
    )
  )
    throw badRequestError('scheduledDailyHoursExceeded');
  const violation = overtimeLimitViolation(days, planned.limits, months);
  if (violation) throw badRequestError(violation);
}
