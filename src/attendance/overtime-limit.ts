import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  ne,
  notInArray,
} from 'drizzle-orm';

import {
  platformDateString,
  platformMonthStart,
} from '../common/constants/timezone.js';
import {
  attendanceEvent,
  attendanceRequest,
  attendanceSettings,
  attendanceShift,
  type AttendanceDayKind,
  type ShiftBreak,
} from '../db/schema/attendance.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { Transaction } from './attendance-audit.js';
import { badRequestError } from './attendance-errors.js';
import {
  blockingRequestStatuses,
  countedIntervals,
  countedRequestStatuses,
  EXTENDED_MONTHLY_OVERTIME_SECONDS,
  EXTENDED_PERIOD_OVERTIME_SECONDS,
  intersectIntervals,
  MAX_DAILY_WORK_SECONDS,
  MAX_MONTHLY_OVERTIME_SECONDS,
  MAX_SHIFT_MS,
  OVERTIME_EXTENSION_MONTHS,
  overtimeExtensionPeriodOf,
  scheduledLeaveSeconds,
  scheduledWorkIntervals,
  scheduledWorkSeconds,
  subtractIntervals,
  summarizeEvents,
  totalMs,
  type ScheduledShift,
  type TimeInterval,
} from './attendance-rules.js';
import {
  loadSameEmployerSiblings,
  loadStoreTravelMinutes,
  lockSharedEmployees,
  type StoreTravelMinutes,
  storeTravels,
} from './sibling-stores.js';

const NORMAL_DAILY_SECONDS = 8 * 3600;

type LimitedShift = ScheduledShift & {
  id: string;
  organizationId?: string;
  punched?: TimeInterval[];
};

export type PlannedShift = LimitedShift & {
  dayKind: AttendanceDayKind;
  otherStore?: boolean;
};

interface PlannedOvertime {
  shiftId: string | null;
  startsAt: Date;
  endsAt: Date;
}

export interface PlannedWorkDay {
  date: string;
  dayKind: AttendanceDayKind;
  otherStoreOnly?: boolean;
  seconds: number;
}

interface PlannedLeave {
  startsAt: Date;
  endsAt: Date;
}

// §36 III 休息日全數計入；國定假日、特休與平日只計超過 8 小時的部分；§40 例假日不計
export const countedOvertimeSeconds = ({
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
  shift: LimitedShift,
  overtime: PlannedOvertime[],
  leaves: PlannedLeave[],
) =>
  shift.punched
    ? Math.floor(
        totalMs(
          intersectIntervals(shift.punched, [
            ...scheduledWorkIntervals(shift),
            ...overtime
              .filter(({ shiftId }) => shiftId === shift.id)
              .map(({ startsAt, endsAt }) => ({
                start: startsAt.getTime(),
                end: endsAt.getTime(),
              })),
          ]),
        ) / 1000,
      )
    : scheduledWorkSeconds(shift) -
      scheduledLeaveSeconds(shift, leaves) +
      overtimeOutsideShiftSeconds(shift, overtime);

export const plannedWorkDays = (
  shifts: PlannedShift[],
  overtime: PlannedOvertime[],
  leaves: PlannedLeave[],
  travelMinutes: StoreTravelMinutes = new Map(),
): PlannedWorkDay[] => {
  const days = new Map<string, Omit<PlannedWorkDay, 'date'>>();
  const worked = shifts.map((shift) => ({
    shift,
    seconds: plannedShiftSeconds(shift, overtime, leaves),
  }));
  const travels = storeTravels(
    worked.filter(({ seconds }) => seconds > 0).map(({ shift }) => shift),
    travelMinutes,
  );
  for (const { shift, seconds } of worked) {
    const date = platformDateString(shift.startsAt);
    const day = days.get(date);
    const travel = travels.find(({ shiftId }) => shiftId === shift.id);
    days.set(date, {
      dayKind: shift.dayKind,
      otherStoreOnly: !!shift.otherStore && (day?.otherStoreOnly ?? true),
      seconds:
        (day?.seconds ?? 0) +
        seconds +
        (travel ? Math.floor(totalMs([travel.interval]) / 1000) : 0),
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
  days: PlannedWorkDay[],
  agreedFrom: string | null,
) =>
  days.some(
    (day) =>
      !day.otherStoreOnly &&
      countedOvertimeSeconds(day) > 0 &&
      (agreedFrom === null || day.date < agreedFrom),
  );

function overtimeHoursViolation(
  days: PlannedWorkDay[],
  periods: string[],
  months: Iterable<string>,
) {
  const byMonth = new Map<string, number>();
  for (const day of days) {
    const month = day.date.slice(0, 7);
    byMonth.set(month, (byMonth.get(month) ?? 0) + countedOvertimeSeconds(day));
  }
  for (const month of months) {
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

export function overtimeLimitViolation(
  days: PlannedWorkDay[],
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
  return overtimeHoursViolation(days, periods, checkedMonths);
}

function restoredHoursViolation(
  before: PlannedWorkDay[],
  after: PlannedWorkDay[],
  { agreedFrom, periods }: { agreedFrom: string | null; periods: string[] },
) {
  if (
    after.some(
      ({ dayKind, seconds }, index) =>
        dayKind !== 'regularLeave' &&
        seconds > MAX_DAILY_WORK_SECONDS &&
        seconds > before[index].seconds,
    )
  )
    return 'scheduledDailyHoursExceeded' as const;
  const increased = after.filter(
    (day, index) =>
      countedOvertimeSeconds(day) > countedOvertimeSeconds(before[index]),
  );
  if (overtimeBeforeAgreement(increased, agreedFrom))
    return 'overtimeAgreementRequired' as const;
  return overtimeHoursViolation(
    after,
    periods,
    new Set(increased.map(({ date }) => date.slice(0, 7))),
  );
}

export const loadCountedLeaves = (
  db: Pick<DrizzleDB, 'select'>,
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
        inArray(attendanceRequest.employeeId, employeeIds),
        eq(attendanceRequest.kind, 'leave'),
        inArray(attendanceRequest.status, countedRequestStatuses),
        gt(attendanceRequest.endsAt, from),
        lt(attendanceRequest.startsAt, to),
      ),
    );

export async function withPunchedIntervals<
  T extends {
    id: string;
    endsAt: Date;
    breaks: ShiftBreak[];
    paidBreak: boolean;
  },
>(tx: Transaction, shifts: T[]): Promise<(T & { punched?: TimeInterval[] })[]> {
  const now = new Date();
  const endedIds = shifts
    .filter(({ endsAt }) => endsAt <= now)
    .map(({ id }) => id);
  if (!endedIds.length) return shifts;
  const events = await tx
    .select({
      shiftId: attendanceEvent.shiftId,
      action: attendanceEvent.action,
      occurredAt: attendanceEvent.occurredAt,
      paidBreak: attendanceEvent.paidBreak,
    })
    .from(attendanceEvent)
    .where(inArray(attendanceEvent.shiftId, endedIds))
    .orderBy(asc(attendanceEvent.occurredAt));
  const corrections = await tx
    .select({
      shiftId: attendanceRequest.shiftId,
      status: attendanceRequest.status,
      correctedEvents: attendanceRequest.correctedEvents,
    })
    .from(attendanceRequest)
    .where(
      and(
        inArray(attendanceRequest.shiftId, endedIds),
        eq(attendanceRequest.kind, 'correction'),
        inArray(attendanceRequest.status, blockingRequestStatuses),
      ),
    )
    .orderBy(desc(attendanceRequest.reviewedAt));
  return shifts.map((shift) => {
    const requests = corrections.filter(({ shiftId }) => shiftId === shift.id);
    // 待審的補打卡代表打卡時間還沒定案，先照排定時間計算
    if (
      shift.endsAt > now ||
      requests.some(({ status }) => status !== 'approved')
    )
      return shift;
    const punches =
      requests[0]?.correctedEvents ??
      events
        .filter(({ shiftId }) => shiftId === shift.id)
        .map(({ action, occurredAt, paidBreak }) => ({
          action,
          occurredAt: occurredAt.toISOString(),
          paidBreak,
        }));
    return summarizeEvents(punches, shift).state === 'completed'
      ? { ...shift, punched: countedIntervals(punches, shift) }
      : shift;
  });
}

export async function loadPlannedOvertimeInputs(
  tx: Transaction,
  organizationId: string,
  employeeId: string,
  months: Iterable<string>,
  excludedShiftIds: string[] = [],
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
  const siblings = await loadSameEmployerSiblings(tx, [employeeId]);
  const employeeIds = [employeeId, ...siblings.map((row) => row.employeeId)];
  const shifts = await tx
    .select({
      id: attendanceShift.id,
      organizationId: attendanceShift.organizationId,
      startsAt: attendanceShift.startsAt,
      endsAt: attendanceShift.endsAt,
      breaks: attendanceShift.breaks,
      paidBreak: attendanceShift.paidBreak,
      dayKind: attendanceShift.dayKind,
    })
    .from(attendanceShift)
    .where(
      and(
        inArray(attendanceShift.employeeId, employeeIds),
        ne(attendanceShift.status, 'cancelled'),
        excludedShiftIds.length
          ? notInArray(attendanceShift.id, excludedShiftIds)
          : undefined,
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
        employeeIds,
        from,
        new Date(to.getTime() + MAX_SHIFT_MS),
      )
    : [];
  return {
    limits: { agreedFrom, periods },
    shifts: (await withPunchedIntervals(tx, shifts)).map((shift) => ({
      ...shift,
      otherStore: shift.organizationId !== organizationId,
    })),
    overtime,
    leaves,
    travelMinutes: await loadStoreTravelMinutes(tx, [
      organizationId,
      ...siblings.map((row) => row.organizationId),
    ]),
  };
}

export async function assertRestoredHoursFit(
  tx: Transaction,
  organizationId: string,
  employeeId: string,
  restored: { startsAt: Date; endsAt: Date },
) {
  // 已開始的班不擋：撤假是修正請假與打卡重疊的方式，已發生的超時由薪資試算揭露
  const upcoming = await tx
    .select({ startsAt: attendanceShift.startsAt })
    .from(attendanceShift)
    .where(
      and(
        eq(attendanceShift.organizationId, organizationId),
        eq(attendanceShift.employeeId, employeeId),
        ne(attendanceShift.status, 'cancelled'),
        gt(attendanceShift.startsAt, new Date()),
        lt(attendanceShift.startsAt, restored.endsAt),
        gt(attendanceShift.endsAt, restored.startsAt),
      ),
    );
  if (!upcoming.length) return;
  await lockSharedEmployees(tx, [employeeId]);
  const { limits, shifts, overtime, leaves, travelMinutes } =
    await loadPlannedOvertimeInputs(
      tx,
      organizationId,
      employeeId,
      new Set(
        upcoming.map(({ startsAt }) =>
          platformDateString(startsAt).slice(0, 7),
        ),
      ),
    );
  const upcomingRestored = {
    startsAt: new Date(
      Math.max(
        restored.startsAt.getTime(),
        Math.min(...upcoming.map(({ startsAt }) => startsAt.getTime())),
      ),
    ),
    endsAt: restored.endsAt,
  };
  const violation = restoredHoursViolation(
    plannedWorkDays(
      shifts,
      overtime,
      [...leaves, upcomingRestored],
      travelMinutes,
    ),
    plannedWorkDays(shifts, overtime, leaves, travelMinutes),
    limits,
  );
  if (violation) throw badRequestError(violation);
}
