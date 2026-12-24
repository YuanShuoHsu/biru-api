import { platformDateString } from '../common/constants/timezone.js';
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
  'endAt' | 'serviceDate' | 'startAt' | 'status'
>;

export const isOverdue = (
  { startAt, status }: Pick<Reservation, 'startAt' | 'status'>,
  now: Date,
): boolean => status === 'booked' && heldUntil(startAt) <= now;

/** 後台可以按的狀態；未到可以補入座，誤按入座可以退回 */
export const staffTransitions = (
  { endAt, serviceDate, startAt, status }: TransitioningReservation,
  now: Date,
): StaffReservationStatus[] => {
  const today =
    serviceDate <= platformDateString(now) && now.getTime() < endAt.getTime();

  switch (status) {
    case 'booked':
      return [
        ...(today ? (['seated'] as const) : []),
        ...(isOverdue({ startAt, status }, now) ? (['noShow'] as const) : []),
        'cancelled',
      ];
    case 'noShow':
      return today ? ['seated'] : [];
    case 'seated':
      return today ? ['booked'] : [];
    default:
      return [];
  }
};
