export const RESERVATION_SLIP_VOIDED_EVENT = 'reservation.slipVoided';

/** 已經印出的預約小單不再正確；桌位與時間是小單上印的 */
export interface ReservationSlipVoidedEvent {
  organizationId: string;
  reservationId: string;
  startAt: Date;
  tableNumbers: number[];
}
