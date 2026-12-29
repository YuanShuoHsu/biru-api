export const RESERVATION_UPDATED_EVENT = 'reservation.updated';

export type ReservationChange =
  | 'booked'
  | 'cancelled'
  | 'departed'
  | 'kept'
  | 'moved'
  | 'noShow'
  | 'overdue'
  | 'rescheduled'
  | 'restored'
  | 'seated'
  | 'tableInUse';

export interface ReservationUpdatedEvent {
  change: ReservationChange;
  organizationId: string;
  reservationId: string;
}
