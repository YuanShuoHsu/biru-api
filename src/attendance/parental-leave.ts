import type { AttendanceErrorCode } from './attendance-errors.js';
import { overlapMs } from './attendance-rules.js';
import {
  anniversary,
  calendarLeaveMinutes,
  type ChildLeaveKind,
  eventLeaveDays,
  LEAVE_DAY_MINUTES,
  PARENTHOOD_LEAVE_EXTENDED_FROM,
} from './leave-rules.js';

// https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=N0030018

export interface ParentalRecord {
  id: string;
  kind: ChildLeaveKind;
  leaveCaseId: string;
  startsAt: Date;
  endsAt: Date;
  originalEndsAt?: Date | null;
  leaveMinutes?: number | null;
}

const PARENTAL_DAILY_LIMIT_MINUTES = 30 * 1440;
const CHILDCARE_DAYS_UNDER_THREE = 30;

export const parentalMode = (
  record: Pick<ParentalRecord, 'startsAt' | 'endsAt' | 'originalEndsAt'>,
) =>
  calendarLeaveMinutes(
    record.startsAt,
    record.originalEndsAt ?? record.endsAt,
  ) < PARENTAL_DAILY_LIMIT_MINUTES
    ? ('daily' as const)
    : ('continuous' as const);

// 2027 年起未滿 30 日的留停改請育兒假；之前已核准的按日留停照舊
export const parentalPeriodTooShort = (
  record: Pick<ParentalRecord, 'startsAt' | 'endsAt'>,
) =>
  record.startsAt >= PARENTHOOD_LEAVE_EXTENDED_FROM &&
  parentalMode(record) === 'daily';

export const parentalAgeLimit = (birthDate: Date, endsAt: Date) =>
  anniversary(birthDate, endsAt > PARENTHOOD_LEAVE_EXTENDED_FROM ? 108 : 36);

const withinParentalAge = (
  birthDate: Date,
  { startsAt, endsAt }: Pick<ParentalRecord, 'startsAt' | 'endsAt'>,
) =>
  startsAt >= birthDate &&
  endsAt <= parentalAgeLimit(birthDate, endsAt) &&
  (startsAt >= PARENTHOOD_LEAVE_EXTENDED_FROM ||
    endsAt <= PARENTHOOD_LEAVE_EXTENDED_FROM ||
    anniversary(birthDate, 36) >= PARENTHOOD_LEAVE_EXTENDED_FROM);

const childcareDays = (record: ParentalRecord) =>
  (record.leaveMinutes ?? 0) / LEAVE_DAY_MINUTES;

// 育兒假跨過沒排班的日子時，只有請假的那幾天計入兩年
const usedMs = (record: ParentalRecord, from: number, to: number) =>
  record.kind === 'childcare'
    ? record.startsAt.getTime() >= from && record.startsAt.getTime() < to
      ? childcareDays(record) * 1440 * 60000
      : 0
    : overlapMs(
        { start: record.startsAt.getTime(), end: record.endsAt.getTime() },
        from,
        to,
      );

interface ParentalCase {
  id: string;
  eventDate: Date;
  childId?: string | null;
}

export function parentalLeaveErrors(
  records: ParentalRecord[],
  cases: ParentalCase[],
) {
  const errors = new Set<AttendanceErrorCode>();
  for (const record of records) {
    const child = cases.find((item) => item.id === record.leaveCaseId);
    if (
      !child ||
      !withinParentalAge(child.eventDate, record) ||
      !calendarLeaveMinutes(record.startsAt, record.endsAt)
    )
      errors.add('invalidParentalInterval');
  }
  const children = [
    ...new Map(cases.map((item) => [item.childId ?? item.id, item])).values(),
  ];
  for (const child of children) {
    const caseIds = new Set(
      cases
        .filter(
          (item) => (item.childId ?? item.id) === (child.childId ?? child.id),
        )
        .map((item) => item.id),
    );
    const leaves = records
      .filter((record) => caseIds.has(record.leaveCaseId))
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    if (!leaves.length) continue;
    const used = leaves.reduce(
      (sum, record) => sum + usedMs(record, -Infinity, Infinity),
      0,
    );
    const first = leaves[0].startsAt;
    if (used > anniversary(first, 24).getTime() - first.getTime())
      errors.add('parentalTotalLimit');
    const unpaidLeaves = leaves.filter((record) => record.kind === 'parental');
    const daily = unpaidLeaves
      .filter((record) => parentalMode(record) === 'daily')
      .reduce(
        (sum, record) =>
          sum + calendarLeaveMinutes(record.startsAt, record.endsAt),
        0,
      );
    if (daily > PARENTAL_DAILY_LIMIT_MINUTES) errors.add('parentalDailyLimit');
    const shortLimit = unpaidLeaves.some(
      (record) => record.startsAt >= PARENTHOOD_LEAVE_EXTENDED_FROM,
    )
      ? 4
      : 2;
    if (
      unpaidLeaves.filter(
        (record) =>
          parentalMode(record) === 'continuous' &&
          (record.originalEndsAt ?? record.endsAt) <
            anniversary(record.startsAt, 6),
      ).length > shortLimit
    )
      errors.add('parentalShortLimit');
    const childcare = leaves.filter((record) => record.kind === 'childcare');
    const thirdBirthday = anniversary(child.eventDate, 36);
    const daysOf = (items: ParentalRecord[]) =>
      items.reduce((sum, record) => sum + childcareDays(record), 0);
    if (daysOf(childcare) > eventLeaveDays.childcare)
      errors.add('childcareLeaveLimit');
    if (
      daysOf(childcare.filter((record) => record.startsAt < thirdBirthday)) >
      CHILDCARE_DAYS_UNDER_THREE
    )
      errors.add('childcareLeaveUnderThreeLimit');
    const born = child.eventDate.getTime(),
      until = anniversary(child.eventDate, 108).getTime();
    const overlapping = records.filter(
      (record) =>
        record.endsAt.getTime() > born && record.startsAt.getTime() < until,
    );
    if (overlapping.length) {
      const from = Math.max(
        born,
        Math.min(...overlapping.map((record) => record.startsAt.getTime())),
      );
      const nextBirth = Math.min(
        until,
        ...cases
          .filter((item) => item.eventDate > child.eventDate)
          .map((item) => item.eventDate.getTime()),
      );
      if (
        overlapping.reduce(
          (sum, record) => sum + usedMs(record, born, nextBirth),
          0,
        ) >
        anniversary(new Date(from), 24).getTime() - from
      )
        errors.add('parentalTotalLimit');
    }
  }
  return [...errors];
}
