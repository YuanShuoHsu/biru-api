import { platformDateString } from '../common/constants/timezone.js';
import type { StoreClosedBy } from '../common/utils/store-closure.js';
import type { Reservation } from '../db/schema/reservations.js';

import { heldUntil } from './reservation-rules.js';

export const STAFF_RESERVATION_STATUSES = [
  'booked',
  'seated',
  'noShow',
  'cancelled',
] as const satisfies readonly Reservation['status'][];

export type StaffReservationStatus =
  (typeof STAFF_RESERVATION_STATUSES)[number];

type TransitioningReservation = Pick<
  Reservation,
  'endAt' | 'endedAt' | 'serviceDate' | 'startAt' | 'status'
> & { closedBy: StoreClosedBy | null };

export const isOverdue = (
  {
    closedBy,
    startAt,
    status,
  }: Pick<TransitioningReservation, 'closedBy' | 'startAt' | 'status'>,
  now: Date,
): boolean => status === 'booked' && !closedBy && heldUntil(startAt) <= now;

export const canDepart = (
  { endAt, endedAt, status }: Pick<Reservation, 'endAt' | 'endedAt' | 'status'>,
  now: Date,
): boolean => status === 'seated' && !endedAt && now < endAt;

/** 後台可以按的狀態；未到與忘了報到的事後仍可補入座，誤按入座或已離席可以退回 */
export const staffTransitions = (
  {
    closedBy,
    endAt,
    endedAt,
    serviceDate,
    startAt,
    status,
  }: TransitioningReservation,
  now: Date,
): StaffReservationStatus[] => {
  const arrived = serviceDate <= platformDateString(now);

  switch (status) {
    case 'booked':
      return [
        ...(arrived ? (['seated'] as const) : []),
        ...(isOverdue({ closedBy, startAt, status }, now)
          ? (['noShow'] as const)
          : []),
        'cancelled',
      ];
    case 'noShow':
      return arrived ? ['seated'] : [];
    case 'seated':
      if (now >= endAt) return [];

      return endedAt ? ['seated'] : ['booked'];
    default:
      return [];
  }
};
