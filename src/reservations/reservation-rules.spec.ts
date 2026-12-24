import {
  canModifyReservation,
  checkInOpensAt,
  exceededHoldingLimit,
  heldUntil,
  isBookableDate,
  reservationSlots,
} from './reservation-rules.js';

const at = (time: string) => new Date(`${time}+08:00`);
const times = (slots: { startAt: Date }[]) =>
  slots.map(({ startAt }) =>
    startAt.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Taipei',
    }),
  );

const opening = {
  closesAt: at('2026-12-20T18:00:00'),
  opensAt: at('2026-12-20T09:00:00'),
};
const earlyMorning = at('2026-12-20T00:00:00');

describe('reservation slots', () => {
  it('ends group slots so their 120 minutes finish by closing', () => {
    const slots = reservationSlots({
      now: earlyMorning,
      openings: [opening],
      partySize: 2,
      serviceDate: '2026-12-20',
    });

    expect(times(slots).at(0)).toBe('09:00');
    expect(times(slots).at(-1)).toBe('16:00');
    expect(slots.at(-1)!.endAt).toEqual(at('2026-12-20T18:00:00'));
    expect(slots).toHaveLength(15);
  });

  it('lets a single diner book until the last half hour and occupy the table until closing', () => {
    const slots = reservationSlots({
      now: earlyMorning,
      openings: [opening],
      partySize: 1,
      serviceDate: '2026-12-20',
    });

    expect(times(slots).at(-1)).toBe('17:30');
    expect(
      slots.every(
        ({ endAt }) => endAt.getTime() === opening.closesAt.getTime(),
      ),
    ).toBe(true);
  });

  it('starts slots on the half hour after an off-grid opening and per opening interval', () => {
    const slots = reservationSlots({
      now: earlyMorning,
      openings: [
        {
          closesAt: at('2026-12-20T14:00:00'),
          opensAt: at('2026-12-20T11:10:00'),
        },
        {
          closesAt: at('2026-12-20T21:00:00'),
          opensAt: at('2026-12-20T17:00:00'),
        },
      ],
      partySize: 4,
      serviceDate: '2026-12-20',
    });

    expect(times(slots)).toEqual([
      '11:30',
      '12:00',
      '17:00',
      '17:30',
      '18:00',
      '18:30',
      '19:00',
    ]);
  });

  it('requires booking at least 120 minutes ahead', () => {
    const slots = reservationSlots({
      now: at('2026-12-20T10:01:00'),
      openings: [opening],
      partySize: 2,
      serviceDate: '2026-12-20',
    });

    expect(times(slots).at(0)).toBe('12:30');

    expect(
      times(
        reservationSlots({
          now: at('2026-12-20T10:00:00'),
          openings: [opening],
          partySize: 2,
          serviceDate: '2026-12-20',
        }),
      ).at(0),
    ).toBe('12:00');
  });

  it('offers dates from today through 30 days ahead in Taiwan time', () => {
    const now = at('2026-12-16T00:30:00');

    expect(isBookableDate('2026-12-15', now)).toBe(false);
    expect(isBookableDate('2026-12-16', now)).toBe(true);
    expect(isBookableDate('2027-01-15', now)).toBe(true);
    expect(isBookableDate('2027-01-16', now)).toBe(false);
    expect(
      reservationSlots({
        now,
        openings: [
          {
            closesAt: at('2027-01-15T18:00:00'),
            opensAt: at('2027-01-15T09:00:00'),
          },
        ],
        partySize: 2,
        serviceDate: '2027-01-16',
      }),
    ).toEqual([]);
  });

  it('keeps group slots that span adjoining opening intervals', () => {
    const slots = reservationSlots({
      now: earlyMorning,
      openings: [
        {
          closesAt: at('2026-12-20T21:00:00'),
          opensAt: at('2026-12-20T14:00:00'),
        },
        {
          closesAt: at('2026-12-20T14:00:00'),
          opensAt: at('2026-12-20T11:00:00'),
        },
      ],
      partySize: 2,
      serviceDate: '2026-12-20',
    });

    expect(times(slots)).toContain('13:00');
    expect(slots).toHaveLength(17);
  });

  it('does not repeat slots of overlapping opening intervals', () => {
    const slots = reservationSlots({
      now: earlyMorning,
      openings: [
        {
          closesAt: at('2026-12-20T15:00:00'),
          opensAt: at('2026-12-20T11:00:00'),
        },
        {
          closesAt: at('2026-12-20T16:00:00'),
          opensAt: at('2026-12-20T13:00:00'),
        },
      ],
      partySize: 1,
      serviceDate: '2026-12-20',
    });

    expect(new Set(times(slots)).size).toBe(slots.length);
    expect(times(slots).at(-1)).toBe('15:30');
    expect(slots.at(-1)!.endAt).toEqual(at('2026-12-20T16:00:00'));
  });

  it('offers slots past midnight for an overnight opening', () => {
    const slots = reservationSlots({
      now: earlyMorning,
      openings: [
        {
          closesAt: at('2026-12-21T02:00:00'),
          opensAt: at('2026-12-20T18:00:00'),
        },
      ],
      partySize: 2,
      serviceDate: '2026-12-20',
    });

    expect(times(slots).at(0)).toBe('18:00');
    expect(times(slots).at(-1)).toBe('00:00');
    expect(slots.at(-1)!.endAt).toEqual(at('2026-12-21T02:00:00'));
  });
});

describe('slots of a store open around the clock', () => {
  const allDay = (date: string, next: string) => ({
    closesAt: at(`${next}T00:00:00`),
    opensAt: at(`${date}T00:00:00`),
  });
  const slotsFor = (partySize: number, nextDayOpenings = true) =>
    reservationSlots({
      nextDayOpenings: nextDayOpenings
        ? [allDay('2026-12-22', '2026-12-23')]
        : [],
      now: earlyMorning,
      openings: [allDay('2026-12-21', '2026-12-22')],
      partySize,
      serviceDate: '2026-12-21',
    });

  it('lets a group dine past midnight into the next opening', () => {
    expect(times(slotsFor(2)).at(-1)).toBe('23:30');
    expect(slotsFor(2)).toHaveLength(48);
    expect(times(slotsFor(2, false)).at(-1)).toBe('22:00');
  });

  it('occupies the table of a single diner only until midnight', () => {
    expect(slotsFor(1).at(-1)).toEqual({
      endAt: at('2026-12-22T00:00:00'),
      startAt: at('2026-12-21T23:30:00'),
    });
  });
});

describe('times around the start', () => {
  const startAt = at('2026-12-20T12:00:00');

  it('stops changes from 2 hours before', () => {
    expect(canModifyReservation(startAt, at('2026-12-20T10:00:00'))).toBe(true);
    expect(canModifyReservation(startAt, at('2026-12-20T10:00:01'))).toBe(
      false,
    );
  });

  it('opens check-in 15 minutes before and holds the table for 10 minutes', () => {
    expect(checkInOpensAt(startAt)).toEqual(at('2026-12-20T11:45:00'));
    expect(heldUntil(startAt)).toEqual(at('2026-12-20T12:10:00'));
  });
});

describe('holding limit', () => {
  const requested = { organizationId: 'a', serviceDate: '2026-12-20' };

  it('allows a second future reservation at another store or day', () => {
    expect(
      exceededHoldingLimit(
        [{ organizationId: 'a', serviceDate: '2026-12-21' }],
        requested,
      ),
    ).toBeNull();
  });

  it('rejects a second reservation at the same store on the same day', () => {
    expect(
      exceededHoldingLimit(
        [{ organizationId: 'a', serviceDate: '2026-12-20' }],
        requested,
      ),
    ).toBe('sameStoreDay');
  });

  it('rejects a third future reservation across the brand', () => {
    expect(
      exceededHoldingLimit(
        [
          { organizationId: 'b', serviceDate: '2026-12-20' },
          { organizationId: 'a', serviceDate: '2026-12-22' },
        ],
        requested,
      ),
    ).toBe('brandWide');
  });
});
