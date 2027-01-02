import {
  overlapMs,
  scheduledWorkSeconds,
  type ScheduledShift,
  type TimeInterval,
} from '../attendance/attendance-rules.js';
import {
  DAY_MS,
  platformDayNumber,
  platformMidnight,
  toPlatformTime,
} from '../common/constants/timezone.js';
import type { PayrollTerms } from '../db/schema/payroll.js';

import {
  addRatios,
  ratio,
  type Ratio,
  recurringAllowanceCents,
  roundRatio,
} from './payroll-calculation.js';

export const NORMAL_DAILY_SECONDS = 8 * 3600;

export const monthDays = (month: string) => {
  const [year, number] = month.split('-').map(Number);

  return new Date(Date.UTC(year, number, 0)).getUTCDate();
};

export const intervalSeconds = (
  interval: TimeInterval,
  from = -Infinity,
  to = Infinity,
) => Math.floor(overlapMs(interval, from, to) / 1000);
export function periodWork(intervals: TimeInterval[], start: Date, end: Date) {
  const sum = (from: number, to: number) =>
    Math.floor(
      intervals.reduce(
        (total, interval) => total + overlapMs(interval, from, to),
        0,
      ) / 1000,
    );
  return {
    seconds: sum(start.getTime(), end.getTime()),
    offsetSeconds: sum(-Infinity, start.getTime()),
    totalSeconds: sum(-Infinity, Infinity),
  };
}

const insuranceDayRange = (end: Date, from: number, to: number) => {
  const localNumber = (time: number) =>
    toPlatformTime(new Date(time)).getUTCDate();
  return [
    Math.min(localNumber(from), 30),
    platformDayNumber(to - 1) === platformDayNumber(end.getTime() - 1)
      ? 30
      : Math.min(localNumber(to - 1), 30),
  ] as const;
};

export function contributionCoverageDays(
  start: Date,
  end: Date,
  hiredAt: Date,
  terminatedAt: Date | null,
  suspensions: { startsAt: Date; endsAt: Date }[],
) {
  const first = Math.max(start.getTime(), hiredAt.getTime());
  const last = Math.min(end.getTime(), terminatedAt?.getTime() ?? Infinity);
  if (first >= last) return 0;
  const [firstDay, lastDay] = insuranceDayRange(end, first, last);
  const suspended = new Set<number>();
  for (const suspension of suspensions) {
    const from = Math.max(first, suspension.startsAt.getTime());
    const to = Math.min(last, suspension.endsAt.getTime());
    if (from >= to) continue;
    const [fromDay, toDay] = insuranceDayRange(end, from, to);
    for (let day = fromDay; day <= toDay; day++) suspended.add(day);
  }
  return Math.max(0, lastDay - firstDay + 1 - suspended.size);
}

export function employmentPeriod(
  start: Date,
  end: Date,
  hiredAt: Date,
  terminatedAt: Date | null,
  proration: 'thirtyDays' | 'calendarDays' | undefined,
) {
  const day = platformDayNumber;
  const first = Math.max(start.getTime(), hiredAt.getTime());
  const last = Math.min(end.getTime(), terminatedAt?.getTime() ?? Infinity);
  const days = first < last ? day(last - 1) - day(first) + 1 : 0;
  const monthDays = day(end.getTime()) - day(start.getTime());
  const complete = days === monthDays;
  const denominator = complete
    ? 1
    : proration === 'calendarDays'
      ? monthDays
      : 30;
  const numerator = complete ? 1 : Math.min(days, denominator);
  const [firstInsuranceDay, lastInsuranceDay] = insuranceDayRange(
    end,
    first,
    last,
  );
  return {
    numerator,
    denominator,
    partial: !complete,
    coverageDays: days
      ? Math.max(0, lastInsuranceDay - firstInsuranceDay + 1)
      : 0,
    healthCharged: days > 0 && day(last - 1) === day(end.getTime() - 1),
  };
}

// 日薪是月薪除以 30，二月底薪卻以整月或 28 日扣除，不補足就會少於照給的月薪
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=50
export function calendarLeaveDailyFloor(
  terms: PayrollTerms,
  monthDays: number,
  wholeMonthUnpaidSeconds: number | null,
  lastMonthWageCents = 0n,
) {
  const agreedCents =
    terms.salaryType === 'monthly'
      ? BigInt(terms.salaryCents) + recurringAllowanceCents(terms)
      : 0n;
  const monthlyCents =
    agreedCents > 0n && lastMonthWageCents > agreedCents
      ? lastMonthWageCents
      : agreedCents;
  if (monthDays >= 30) return ratio(0n);
  if (terms.monthlyProration === 'calendarDays')
    return ratio(monthlyCents, BigInt(monthDays));
  if (wholeMonthUnpaidSeconds === null) return ratio(0n);
  const unpaid = BigInt(Math.round(wholeMonthUnpaidSeconds));
  const paid = BigInt(monthDays) * 86400n - unpaid;
  return paid > 0n
    ? ratio(monthlyCents * (30n * 86400n - unpaid), 30n * paid)
    : ratio(0n);
}

export function calendarLeavePay(
  leaves: {
    startsAt: Date;
    endsAt: Date;
    leaveCaseId: string | null;
    paidPercent: number | null;
  }[],
  cases: { id: string; dailyPayCents: string | null }[],
  coveredStart: number,
  coveredEnd: number,
  floorOf: (leaveCaseId: string) => Ratio,
) {
  let cents = ratio(0n),
    missingPay = false;
  for (const leave of leaves) {
    const leaveCase = cases.find((item) => item.id === leave.leaveCaseId);
    if (!leaveCase?.dailyPayCents) {
      missingPay = true;
      continue;
    }
    const leaveSeconds = intervalSeconds(
      { start: leave.startsAt.getTime(), end: leave.endsAt.getTime() },
      coveredStart,
      coveredEnd,
    );
    const floor = floorOf(leaveCase.id);
    const dailyPay = BigInt(leaveCase.dailyPayCents) * floor.denominator;
    cents = addRatios(
      cents,
      ratio(
        (dailyPay > floor.numerator ? dailyPay : floor.numerator) *
          BigInt(Math.round(leaveSeconds)) *
          BigInt(leave.paidPercent ?? 0),
        86400n * 100n * floor.denominator,
      ),
    );
  }
  return {
    payCents: roundRatio(cents.numerator, cents.denominator),
    missingPay,
  };
}

export function exceedsWeeklySchedule(
  shifts: (ScheduledShift & { dayKind: string })[],
  start: Date,
  end: Date,
) {
  const days = new Map<number, { weekStart: number; seconds: number }>();
  for (const shift of shifts) {
    if (shift.dayKind !== 'workday') continue;
    const weekStart =
      platformMidnight(shift.startsAt.getTime()) -
      ((toPlatformTime(shift.startsAt).getUTCDay() + 6) % 7) * DAY_MS;
    if (weekStart >= end.getTime() || weekStart + 7 * DAY_MS <= start.getTime())
      continue;
    const day = platformDayNumber(shift.startsAt.getTime());
    days.set(day, {
      weekStart,
      seconds: (days.get(day)?.seconds ?? 0) + scheduledWorkSeconds(shift),
    });
  }
  // 每日超過 8 小時的部分已計為加班，不再占每週 40 小時
  const weeks = new Map<number, number>();
  for (const { weekStart, seconds } of days.values())
    weeks.set(
      weekStart,
      (weeks.get(weekStart) ?? 0) + Math.min(seconds, 8 * 3600),
    );
  return [...weeks.values()].some((seconds) => seconds > 40 * 3600);
}

export function clipToPeriod<
  T extends { startsAt: Date; endsAt: Date; originalEndsAt: Date | null },
>(request: T, start: Date, end: Date) {
  const startsAt = Math.max(start.getTime(), request.startsAt.getTime());
  const endsAt = Math.min(end.getTime(), request.endsAt.getTime());
  return {
    ...request,
    startsAt: new Date(startsAt),
    endsAt: new Date(Math.max(startsAt, endsAt)),
    originalEndsAt: undefined,
    leaveMinutes: Math.max(0, (endsAt - startsAt) / 60000),
  };
}
