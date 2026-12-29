import type { SpecialOpeningHours } from '../common/utils/opening-hours.js';
import {
  storeClosure,
  type StoreClosedBy,
} from '../common/utils/store-closure.js';

import { GROUP_PARTY_SIZE } from './reservation-rules.js';

/** 訂位時間落在營業時間外的原因；團體要能坐到結束，1 人只要開始時有營業 */
export const reservationClosure = (
  openingHours: string | null,
  specialHours: SpecialOpeningHours[],
) => {
  const closedBy = storeClosure(openingHours, specialHours);

  return ({
    endAt,
    partySize,
    startAt,
  }: {
    endAt: Date;
    partySize: number;
    startAt: Date;
  }): StoreClosedBy | null => {
    const minutes =
      partySize >= GROUP_PARTY_SIZE
        ? (endAt.getTime() - startAt.getTime()) / 60_000
        : 1;

    return closedBy(
      startAt,
      (calendar) => calendar.minutesUntilClose(startAt, minutes) < minutes,
    );
  };
};
