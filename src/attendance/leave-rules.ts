import {
  DAY_MS,
  PLATFORM_UTC_OFFSET_MS,
  platformMidnight,
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import type { StatutoryLeaveKind } from '../db/schema/attendance.js';

// 育兒假以日為單位，不論當天排定幾小時都記成一日
export const LEAVE_DAY_MINUTES = 480;

export function anniversary(hiredAt: Date, months: number) {
  const date = toPlatformTime(hiredAt);
  const first = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1),
  );
  const last = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(date.getUTCDate(), last));
  return new Date(first.getTime() - PLATFORM_UTC_OFFSET_MS);
}

export function annualLeavePeriod(
  hiredAt: Date,
  at: Date,
  weeklyMinutesAt: (at: Date) => number = () => 2400,
) {
  if (at < anniversary(hiredAt, 6)) return null;
  const years =
    toPlatformTime(at).getUTCFullYear() -
    toPlatformTime(hiredAt).getUTCFullYear();
  const completed = at < anniversary(hiredAt, years * 12) ? years - 1 : years;
  const months = completed < 1 ? 6 : completed * 12;
  const days =
    completed < 1
      ? 3
      : completed < 2
        ? 7
        : completed < 3
          ? 10
          : completed < 5
            ? 14
            : completed < 10
              ? 15
              : Math.min(30, completed + 6);
  const start = anniversary(hiredAt, months);

  return {
    start,
    end: anniversary(hiredAt, completed < 1 ? 12 : (completed + 1) * 12),
    minutes: Math.ceil(
      (days * 480 * Math.min(weeklyMinutesAt(start), 2400)) / 2400,
    ),
  };
}

interface AnnualLeaveLedgerEntry {
  start: Date;
  end: Date;
  minutes: number;
  carriedInMinutes: number;
  usedMinutes: number;
  expiredMinutes: number;
  unusedMinutes: number;
  deferred: boolean;
  carryOutMinutes: number;
}

export function annualLeaveLedger(
  hiredAt: Date,
  at: Date,
  weeklyMinutesAt: (at: Date) => number = () => 2400,
  leaves: { startsAt: Date; leaveMinutes: number | null }[] = [],
  deferredPeriodStarts: Date[] = [],
) {
  const deferrals = new Set(deferredPeriodStarts.map((date) => date.getTime()));
  const entries: AnnualLeaveLedgerEntry[] = [];
  let carriedInMinutes = 0;
  let period = annualLeavePeriod(
    hiredAt,
    anniversary(hiredAt, 6),
    weeklyMinutesAt,
  );

  while (period && period.start <= at) {
    const { start, end, minutes } = period;
    const usedMinutes = leaves
      .filter((leave) => leave.startsAt >= start && leave.startsAt < end)
      .reduce((sum, leave) => sum + (leave.leaveMinutes ?? 0), 0);
    // 遞延時數先扣，否則它會在期末失效而當期額度還留著
    const fromCarry = Math.min(usedMinutes, carriedInMinutes);
    const unusedMinutes = Math.max(0, minutes - (usedMinutes - fromCarry));
    const deferred = deferrals.has(start.getTime());
    const carryOutMinutes = deferred ? unusedMinutes : 0;

    entries.push({
      start,
      end,
      minutes,
      carriedInMinutes,
      usedMinutes,
      expiredMinutes: carriedInMinutes - fromCarry,
      unusedMinutes,
      deferred,
      carryOutMinutes,
    });
    carriedInMinutes = carryOutMinutes;
    period = annualLeavePeriod(hiredAt, end, weeklyMinutesAt);
  }

  return entries;
}

export function statutoryLeavePeriod(
  kind: StatutoryLeaveKind,
  hiredAt: Date,
  at: Date,
  weeklyMinutesAt: (at: Date) => number = () => 2400,
) {
  if (!hasStatutoryQuota(kind)) return null;
  if (kind === 'annual') return annualLeavePeriod(hiredAt, at, weeklyMinutesAt);
  const date = toPlatformTime(at),
    year = date.getUTCFullYear(),
    month = date.getUTCMonth();
  const start = platformMonthStart(year, kind === 'menstrual' ? month : 0);
  const end = platformMonthStart(year, kind === 'menstrual' ? month + 1 : 12);
  const days =
    kind === 'personal'
      ? 14
      : kind === 'familyCare'
        ? 7
        : kind === 'sick'
          ? 30
          : kind === 'menstrual'
            ? 1
            : 0;
  return {
    start,
    end,
    minutes: Math.ceil(
      days *
        480 *
        (kind === 'menstrual'
          ? 1
          : Math.min(weeklyMinutesAt(start), 2400) / 2400),
    ),
  };
}

export const statutoryPaidPercent = (kind: StatutoryLeaveKind) =>
  kind === 'annual' ||
  kind === 'official' ||
  kind === 'jobSearch' ||
  (isEventLeave(kind) && !isChildLeave(kind))
    ? 100
    : kind === 'sick' ||
        kind === 'hospitalSick' ||
        kind === 'pregnancyRest' ||
        kind === 'menstrual'
      ? 50
      : 0;

export const effectivePaidPercent = (
  kind: StatutoryLeaveKind,
  override: number | null,
) => Math.max(override ?? 0, statutoryPaidPercent(kind));

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030014&flno=15
export const eventLeaveDays = {
  parental: 731,
  childcare: 60,
  marriage: 14,
  funeral8: 8,
  funeral6: 6,
  funeral3: 3,
  prenatal: 7,
  paternity: 14,
  maternity: 98,
  miscarriage28: 28,
  miscarriage7: 14,
  miscarriage5: 10,
  occupationalInjury: 731,
} as const;

const eventLeaveDaysBefore2027: Partial<
  Record<keyof typeof eventLeaveDays, number>
> = { paternity: 7, maternity: 56, miscarriage7: 7, miscarriage5: 5 };

export const PARENTHOOD_LEAVE_EXTENDED_FROM = new Date(
  '2027-01-01T00:00:00+08:00',
);

// 施行當天舊制的假還能請，就改用新天數：產假看舊天數是否已滿，陪產假看是否仍在分娩當日起 15 日內
// https://www.mol.gov.tw/1607/28162/28166/90735/100097/post
// https://www.mol.gov.tw/1607/28162/28166/90735/102471/post
export function parenthoodLeaveDays(
  kind: keyof typeof eventLeaveDays,
  { eventDate, startsAt }: { eventDate: Date; startsAt: Date },
) {
  const previous = eventLeaveDaysBefore2027[kind];
  if (!previous) return eventLeaveDays[kind];
  const lastUsable =
    kind === 'paternity'
      ? eventDate.getTime() + 15 * DAY_MS
      : startsAt.getTime() + previous * DAY_MS;
  return lastUsable > PARENTHOOD_LEAVE_EXTENDED_FROM.getTime()
    ? eventLeaveDays[kind]
    : previous;
}
export function isEventLeave(
  kind: StatutoryLeaveKind,
): kind is keyof typeof eventLeaveDays {
  return Object.hasOwn(eventLeaveDays, kind);
}

// 以子女區分、共用兩年上限的假
export const CHILD_LEAVE_KINDS = [
  'parental',
  'childcare',
] as const satisfies readonly StatutoryLeaveKind[];

export type ChildLeaveKind = (typeof CHILD_LEAVE_KINDS)[number];

export const isChildLeave = (
  kind: StatutoryLeaveKind,
): kind is ChildLeaveKind =>
  (CHILD_LEAVE_KINDS as readonly StatutoryLeaveKind[]).includes(kind);

export function requiresMedicalCertificate(kind: StatutoryLeaveKind) {
  return kind === 'hospitalSick' || kind === 'pregnancyRest';
}

// https://www.mol.gov.tw/1607/28162/28166/90735/99106/post
export const MARRIAGE_LEAVE_EXTENDED_FROM = new Date(
  '2026-10-01T00:00:00+08:00',
);

export const marriageLeaveDays = (endsAt: Date) =>
  endsAt > MARRIAGE_LEAVE_EXTENDED_FROM ? eventLeaveDays.marriage : 8;

export const hasStatutoryQuota = (kind: StatutoryLeaveKind) =>
  kind !== 'custom' &&
  kind !== 'official' &&
  kind !== 'jobSearch' &&
  !isEventLeave(kind);

export const isOpenEndedCalendarLeave = (kind: StatutoryLeaveKind) =>
  kind === 'occupationalInjury';

export const CALENDAR_LEAVE_KINDS = [
  'parental',
  'occupationalInjury',
  'maternity',
  'miscarriage28',
  'miscarriage7',
  'miscarriage5',
] as const satisfies readonly StatutoryLeaveKind[];

export function isCalendarLeave(kind: StatutoryLeaveKind) {
  return (CALENDAR_LEAVE_KINDS as readonly StatutoryLeaveKind[]).includes(kind);
}

export const fixedCalendarLeaveDays = (kind: StatutoryLeaveKind) =>
  isEventLeave(kind) &&
  isCalendarLeave(kind) &&
  kind !== 'parental' &&
  !isOpenEndedCalendarLeave(kind)
    ? eventLeaveDays[kind]
    : null;

export function eventLeaveEntitlement(
  kind: keyof typeof eventLeaveDays,
  hiredAt: Date,
  startsAt: Date,
  weeklyMinutes: number,
  days: number = eventLeaveDays[kind],
) {
  const calendar = isCalendarLeave(kind);
  const unpaidMiscarriage =
    (kind === 'miscarriage7' || kind === 'miscarriage5') &&
    days === eventLeaveDaysBefore2027[kind];
  return {
    grantedMinutes: calendar
      ? days * 1440
      : kind === 'childcare'
        ? days * LEAVE_DAY_MINUTES
        : Math.ceil((days * 480 * weeklyMinutes) / 2400),
    paidPercent:
      isChildLeave(kind) || unpaidMiscarriage
        ? 0
        : kind !== 'occupationalInjury' &&
            calendar &&
            startsAt < anniversary(hiredAt, 6)
          ? 50
          : 100,
  };
}

// 產假前 8 週是強制休假，之後才能提前銷假；流產假經雇主同意即可
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030014&flno=15
export function earliestReturn(
  kind: StatutoryLeaveKind,
  {
    caseStartsAt,
    endsAt,
    startsAt,
  }: { caseStartsAt: Date; endsAt: Date; startsAt: Date },
) {
  if (kind !== 'parental' && fixedCalendarLeaveDays(kind) === null) return null;
  const from = new Date(
    Math.max(
      startsAt.getTime() + DAY_MS,
      kind === 'parental' ? 0 : PARENTHOOD_LEAVE_EXTENDED_FROM.getTime(),
      kind === 'maternity' ? caseStartsAt.getTime() + 56 * DAY_MS : 0,
    ),
  );
  return from < endsAt ? from : null;
}

export function calendarLeaveMinutes(startsAt: Date, endsAt: Date) {
  const minutes = (endsAt.getTime() - startsAt.getTime()) / 60000;
  return platformMidnight(startsAt.getTime()) === startsAt.getTime() &&
    minutes > 0 &&
    minutes % 1440 === 0
    ? minutes
    : 0;
}
