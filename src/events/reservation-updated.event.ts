export const RESERVATION_UPDATED_EVENT = 'reservation.updated';

export type ReservationChange =
  'booked' | 'cancelled' | 'kept' | 'noShow' | 'rescheduled' | 'seated';

export interface ReservationUpdatedEvent {
  change: ReservationChange;
  organizationId: string;
  reservationId: string;
}
