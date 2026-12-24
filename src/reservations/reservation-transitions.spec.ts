import type { Reservation } from '../db/schema/reservations.js';

import { isOverdue, staffTransitions } from './reservation-transitions.js';

const at = (time: string) => new Date(`2026-12-20T${time}:00+08:00`);
const reservation = (status: Reservation['status']) => ({
  endAt: at('14:00'),
  serviceDate: '2026-12-20',
  startAt: at('12:00'),
  status,
});

describe('overdue reservations', () => {
  it('are booked ones past the 10-minute hold', () => {
    expect(isOverdue(reservation('booked'), at('12:09'))).toBe(false);
    expect(isOverdue(reservation('booked'), at('12:10'))).toBe(true);
    expect(isOverdue(reservation('seated'), at('12:10'))).toBe(false);
  });
});

describe('staff transitions', () => {
  it('only allow a no-show once the reservation is overdue', () => {
    expect(staffTransitions(reservation('booked'), at('09:00'))).toEqual([
      'seated',
      'cancelled',
    ]);
    expect(staffTransitions(reservation('booked'), at('12:10'))).toEqual([
      'seated',
      'noShow',
      'cancelled',
    ]);
  });

  it('do not seat a reservation of a later day or one that has ended', () => {
    expect(
      staffTransitions(
        reservation('booked'),
        new Date('2026-12-19T12:00:00+08:00'),
      ),
    ).toEqual(['cancelled']);
    expect(staffTransitions(reservation('booked'), at('14:00'))).toEqual([
      'noShow',
      'cancelled',
    ]);
  });

  it('let staff undo a mistaken no-show or seating until the reservation ends', () => {
    expect(staffTransitions(reservation('noShow'), at('12:30'))).toEqual([
      'seated',
    ]);
    expect(staffTransitions(reservation('seated'), at('12:30'))).toEqual([
      'booked',
    ]);
    expect(staffTransitions(reservation('noShow'), at('14:00'))).toEqual([]);
    expect(staffTransitions(reservation('cancelled'), at('12:30'))).toEqual([]);
  });
});
