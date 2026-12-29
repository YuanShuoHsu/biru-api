import { platformDateString } from '../constants/timezone.js';

import {
  type OpeningCalendar,
  openingCalendar,
  type SpecialOpeningHours,
  specialHoursOn,
} from './opening-hours.js';

export const STORE_CLOSED_BY = ['openingHours', 'specialHours'] as const;

export type StoreClosedBy = (typeof STORE_CLOSED_BY)[number];

export const storeClosure = (
  openingHours: string | null,
  specialHours: SpecialOpeningHours[],
) => {
  const calendar = openingCalendar(openingHours, specialHours);
  const weekly = openingCalendar(openingHours, []);

  return (
    startAt: Date,
    isClosed: (calendar: OpeningCalendar) => boolean,
  ): StoreClosedBy | null => {
    if (!isClosed(calendar)) return null;

    return specialHoursOn(specialHours, platformDateString(startAt)).length ||
      !isClosed(weekly)
      ? 'specialHours'
      : 'openingHours';
  };
};
