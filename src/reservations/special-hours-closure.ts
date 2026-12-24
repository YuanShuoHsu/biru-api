import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import {
  openingCalendar,
  type SpecialOpeningHours,
  specialHoursOn,
} from '../common/utils/opening-hours.js';

import { GROUP_PARTY_SIZE } from './reservation-rules.js';

/** 特殊營業日讓訂位時間落在營業時間外；團體要能坐到結束，1 人只要開始時有營業 */
export const closedBySpecialHours = (
  openingHours: string | null,
  specialHours: SpecialOpeningHours[],
) => {
  const calendar = openingCalendar(openingHours, specialHours);

  return ({
    endAt,
    partySize,
    startAt,
  }: {
    endAt: Date;
    partySize: number;
    startAt: Date;
  }): boolean => {
    const minutes =
      partySize >= GROUP_PARTY_SIZE
        ? (endAt.getTime() - startAt.getTime()) / 60_000
        : 1;

    return (
      [new Date(startAt.getTime() - DAY_MS), startAt, endAt].some(
        (date) => specialHoursOn(specialHours, platformDateString(date)).length,
      ) && calendar.minutesUntilClose(startAt, minutes) < minutes
    );
  };
};
