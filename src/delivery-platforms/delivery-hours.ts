import {
  DAY_MS,
  PLATFORM_UTC_OFFSET_MS,
  platformClock,
  platformDateString,
  platformDayNumber,
} from '../common/constants/timezone.js';
import {
  type Day,
  DAYS,
  type OpeningCalendar,
  openingCalendar,
  type SpecialOpeningHours,
  weekdayOf,
} from '../common/utils/opening-hours.js';
import { closedBeforeOpening } from '../common/utils/organization-opening.js';
import type { Organization } from '../db/schema/organizations.js';

export const SPECIAL_HOURS_DAYS = 60;

export interface DeliveryPeriod {
  end: string;
  start: string;
}

export interface DeliveryHours {
  // 和每週時段不同的日子，由近到遠；periods 為空是整天不營業
  exceptions: { date: string; periods: DeliveryPeriod[] }[];
  weekly: { day: Day; periods: DeliveryPeriod[] }[];
}

const dayStart = (dayNumber: number) =>
  dayNumber * DAY_MS - PLATFORM_UTC_OFFSET_MS;

// 兩個平台的時段都不能跨過午夜：拆到隔天，並以 23:59 當一天的結尾
const periodsOn = (
  calendar: OpeningCalendar,
  dayNumber: number,
): DeliveryPeriod[] => {
  const from = dayStart(dayNumber);
  const until = from + DAY_MS;

  return [dayNumber - 1, dayNumber]
    .flatMap((day) => calendar.openingIntervals(day))
    .map(({ closesAt, opensAt }) => ({
      end: Math.min(closesAt.getTime(), until),
      start: Math.max(opensAt.getTime(), from),
    }))
    .filter(({ end, start }) => start < end)
    .sort((a, b) => a.start - b.start)
    .map(({ end, start }) => ({
      end: end === until ? '23:59' : platformClock(new Date(end)),
      start: platformClock(new Date(start)),
    }));
};

export const toDeliveryHours = (
  org: Pick<
    Organization,
    'closedAt' | 'comingSoon' | 'openingDate' | 'openingHours'
  >,
  specialHours: SpecialOpeningHours[],
  now: Date,
): DeliveryHours => {
  const today = platformDayNumber(now.getTime());
  const weeklyCalendar = openingCalendar(org.openingHours, []);
  const calendar = openingCalendar(org.openingHours, [
    ...closedBeforeOpening(
      org.closedAt ? { comingSoon: true, openingDate: null } : org,
    ),
    ...specialHours,
  ]);
  const days = Array.from(
    { length: SPECIAL_HOURS_DAYS },
    (_, index) => today + index,
  );

  return {
    exceptions: days.flatMap((day) => {
      const periods = periodsOn(calendar, day);
      const usual = periodsOn(weeklyCalendar, day);

      return JSON.stringify(periods) === JSON.stringify(usual)
        ? []
        : [{ date: platformDateString(new Date(dayStart(day))), periods }];
    }),
    weekly: days
      .slice(0, 7)
      .map((day) => ({
        day: weekdayOf(day),
        periods: periodsOn(weeklyCalendar, day),
      }))
      .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day)),
  };
};
