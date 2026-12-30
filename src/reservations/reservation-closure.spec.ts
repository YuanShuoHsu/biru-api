import { reservationClosure } from './reservation-closure.js';

const at = (time: string) => new Date(`${time}:00+08:00`);
const booked = (from: string, to: string, partySize = 2) => ({
  endAt: at(to),
  partySize,
  startAt: at(from),
});
const special = (openingHours: string | null, date = '2026-12-25') => [
  { openingHours, validFrom: date, validThrough: date },
];

describe('reservations outside the opening hours', () => {
  it('affects every reservation on a closed day only', () => {
    const closedBy = reservationClosure('Mo-Su 09:00-18:00', special(null));

    expect(closedBy(booked('2026-12-25T12:00', '2026-12-25T14:00'))).toBe(
      'specialHours',
    );
    expect(closedBy(booked('2026-12-26T12:00', '2026-12-26T14:00'))).toBeNull();
  });

  it('needs a group to finish by the earlier closing, a single diner only to start', () => {
    const closedBy = reservationClosure(
      'Mo-Su 09:00-18:00',
      special('Mo-Su 09:00-13:00'),
    );

    expect(closedBy(booked('2026-12-25T11:00', '2026-12-25T13:00'))).toBeNull();
    expect(closedBy(booked('2026-12-25T12:00', '2026-12-25T14:00'))).toBe(
      'specialHours',
    );
    expect(
      closedBy(booked('2026-12-25T12:00', '2026-12-25T18:00', 1)),
    ).toBeNull();
    expect(closedBy(booked('2026-12-25T13:00', '2026-12-25T18:00', 1))).toBe(
      'specialHours',
    );
  });

  it('covers reservations running into or out of a special day', () => {
    const closedBy = reservationClosure(null, special(null));

    expect(closedBy(booked('2026-12-24T23:00', '2026-12-25T01:00'))).toBe(
      'specialHours',
    );
    expect(closedBy(booked('2026-12-24T21:30', '2026-12-24T23:30'))).toBeNull();
  });

  it('names the weekly hours when no special day is behind the closure', () => {
    // 2026-12-27 是週日
    const closedBy = reservationClosure('Mo-Sa 09:00-18:00', special(null));

    expect(closedBy(booked('2026-12-27T12:00', '2026-12-27T14:00'))).toBe(
      'openingHours',
    );
    expect(closedBy(booked('2026-12-28T17:00', '2026-12-28T19:00'))).toBe(
      'openingHours',
    );
    expect(closedBy(booked('2026-12-28T12:00', '2026-12-28T14:00'))).toBeNull();
  });

  it('names the special day when it closes a day the weekly hours already close', () => {
    const closedBy = reservationClosure(
      'Mo-Sa 09:00-18:00',
      special(null, '2026-12-27'),
    );

    expect(closedBy(booked('2026-12-27T12:00', '2026-12-27T14:00'))).toBe(
      'specialHours',
    );
  });
});
