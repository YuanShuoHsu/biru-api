import { closedBySpecialHours } from './special-hours-closure.js';

const at = (time: string) => new Date(`${time}:00+08:00`);
const booked = (from: string, to: string, partySize = 2) => ({
  endAt: at(to),
  partySize,
  startAt: at(from),
});
const special = (openingHours: string | null, date = '2026-12-25') => [
  { openingHours, validFrom: date, validThrough: date },
];

describe('reservations affected by special hours', () => {
  it('affects every reservation on a closed day only', () => {
    const closed = closedBySpecialHours('Mo-Su 09:00-18:00', special(null));

    expect(closed(booked('2026-12-25T12:00', '2026-12-25T14:00'))).toBe(true);
    expect(closed(booked('2026-12-26T12:00', '2026-12-26T14:00'))).toBe(false);
  });

  it('needs a group to finish by the earlier closing, a single diner only to start', () => {
    const closed = closedBySpecialHours(
      'Mo-Su 09:00-18:00',
      special('Mo-Su 09:00-13:00'),
    );

    expect(closed(booked('2026-12-25T11:00', '2026-12-25T13:00'))).toBe(false);
    expect(closed(booked('2026-12-25T12:00', '2026-12-25T14:00'))).toBe(true);
    expect(closed(booked('2026-12-25T12:00', '2026-12-25T18:00', 1))).toBe(
      false,
    );
    expect(closed(booked('2026-12-25T13:00', '2026-12-25T18:00', 1))).toBe(
      true,
    );
  });

  it('covers reservations running into or out of a special day', () => {
    const closed = closedBySpecialHours(null, special(null));

    expect(closed(booked('2026-12-24T23:00', '2026-12-25T01:00'))).toBe(true);
    expect(closed(booked('2026-12-24T21:30', '2026-12-24T23:30'))).toBe(false);
  });

  it('leaves reservations outside the regular hours alone without a special day', () => {
    const closed = closedBySpecialHours('Mo-Su 09:00-18:00', []);

    expect(closed(booked('2026-12-25T20:00', '2026-12-25T22:00'))).toBe(false);
  });
});
