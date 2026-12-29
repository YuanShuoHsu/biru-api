import type { Reservation } from '../db/schema/reservations.js';

import {
  canDepart,
  isOverdue,
  staffTransitions,
} from './reservation-transitions.js';

const at = (time: string) => new Date(`2026-12-20T${time}:00+08:00`);
const reservation = (status: Reservation['status']) => ({
  closedBy: null,
  endAt: at('14:00'),
  endedAt: null,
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

  it('never allow a no-show while the store is closed', () => {
    for (const closedBy of ['openingHours', 'specialHours'] as const) {
      const closed = { ...reservation('booked'), closedBy };

      expect(isOverdue(closed, at('12:10'))).toBe(false);
      expect(staffTransitions(closed, at('12:10'))).toEqual([
        'seated',
        'cancelled',
      ]);
    }
  });

  it('do not seat a reservation of a later day', () => {
    expect(
      staffTransitions(
        reservation('booked'),
        new Date('2026-12-19T12:00:00+08:00'),
      ),
    ).toEqual(['cancelled']);
  });

  it('let staff correct a no-show or a missed check-in after the reservation ends', () => {
    expect(staffTransitions(reservation('booked'), at('14:00'))).toEqual([
      'seated',
      'noShow',
      'cancelled',
    ]);
    expect(staffTransitions(reservation('noShow'), at('12:30'))).toEqual([
      'seated',
    ]);
    expect(
      staffTransitions(
        reservation('noShow'),
        new Date('2027-01-05T12:00:00+08:00'),
      ),
    ).toEqual(['seated']);
  });

  it('let staff undo a mistaken seating until the reservation ends', () => {
    expect(staffTransitions(reservation('seated'), at('12:30'))).toEqual([
      'booked',
    ]);
    expect(staffTransitions(reservation('seated'), at('14:00'))).toEqual([]);
    expect(staffTransitions(reservation('cancelled'), at('12:30'))).toEqual([]);
  });

  it('let staff release the table early and undo it until the reservation ends', () => {
    const departed = { ...reservation('seated'), endedAt: at('12:40') };

    expect(canDepart(reservation('seated'), at('12:30'))).toBe(true);
    expect(canDepart(reservation('seated'), at('14:00'))).toBe(false);
    expect(canDepart(reservation('booked'), at('12:30'))).toBe(false);
    expect(canDepart(departed, at('12:50'))).toBe(false);
    expect(staffTransitions(departed, at('12:50'))).toEqual(['seated']);
    expect(staffTransitions(departed, at('14:00'))).toEqual([]);
  });
});
