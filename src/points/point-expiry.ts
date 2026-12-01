import {
  DAY_MS,
  platformMidnight,
  toPlatformTime,
} from '../common/constants/timezone.js';

const POINTS_VALIDITY_YEARS = 1;

export const toExpiresAt = (earnedAt: Date): Date => {
  const earnedDay = toPlatformTime(earnedAt);
  const year = earnedDay.getUTCFullYear() + POINTS_VALIDITY_YEARS;
  const month = earnedDay.getUTCMonth();
  const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const anniversary = Date.UTC(
    year,
    month,
    Math.min(earnedDay.getUTCDate(), lastDayOfMonth),
  );

  return new Date(platformMidnight(anniversary) + DAY_MS - 1);
};
