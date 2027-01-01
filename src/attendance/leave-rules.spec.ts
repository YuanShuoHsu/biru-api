import {
  anniversary,
  annualLeavePeriod,
  calendarLeaveMinutes,
  earliestReturn,
  eventLeaveEntitlement,
  marriageLeaveDays,
  parenthoodLeaveDays,
  statutoryLeavePeriod,
} from './leave-rules.js';

describe('Taiwan statutory leave periods', () => {
  const hired = new Date('2020-07-01T00:00:00+08:00');
  it('grants separate six-month and first-year entitlements', () => {
    expect(
      annualLeavePeriod(hired, new Date('2020-12-31T00:00:00+08:00')),
    ).toBeNull();
    expect(
      annualLeavePeriod(hired, new Date('2021-01-01T00:00:00+08:00'))?.minutes,
    ).toBe(3 * 480);
    expect(
      annualLeavePeriod(hired, new Date('2021-07-01T00:00:00+08:00'))?.minutes,
    ).toBe(7 * 480);
  });
  it.each([
    [2, 10],
    [3, 14],
    [5, 15],
    [10, 16],
    [24, 30],
    [30, 30],
  ])('grants the statutory entitlement at year %i', (years, days) => {
    expect(
      annualLeavePeriod(hired, anniversary(hired, years * 12))?.minutes,
    ).toBe(days * 480);
  });
  it('clamps leap-day anniversaries and prorates part-time hours', () => {
    const leap = new Date('2024-02-29T00:00:00+08:00');
    expect(anniversary(leap, 12).toISOString()).toBe(
      '2025-02-27T16:00:00.000Z',
    );
    expect(
      annualLeavePeriod(
        hired,
        new Date('2021-07-01T00:00:00+08:00'),
        () => 1200,
      )?.minutes,
    ).toBe(7 * 240);
  });
  it.each([
    ['2026-08-31T03:00:00+08:00', -6, '2026-02-27T16:00:00.000Z'],
    ['2026-03-31T03:00:00+08:00', -1, '2026-02-27T16:00:00.000Z'],
    ['2028-02-29T03:00:00+08:00', -12, '2027-02-27T16:00:00.000Z'],
    ['2028-02-29T03:00:00+08:00', -60, '2023-02-27T16:00:00.000Z'],
  ])(
    'clamps %s %i months to Taipei midnight of the month end',
    (at, months, cutoff) => {
      expect(anniversary(new Date(at), months).toISOString()).toBe(cutoff);
    },
  );
  it('keeps monthly menstrual limits separate from annual family-care limits', () => {
    const at = new Date('2026-02-05');
    expect(
      statutoryLeavePeriod('menstrual', hired, at)?.end.toISOString(),
    ).toBe('2026-02-28T16:00:00.000Z');
    expect(statutoryLeavePeriod('familyCare', hired, at)?.minutes).toBe(
      7 * 480,
    );
  });
});

describe('Event leave entitlements', () => {
  it.each([
    ['marriage', 14],
    ['funeral8', 8],
    ['funeral6', 6],
    ['funeral3', 3],
    ['prenatal', 7],
    ['paternity', 14],
  ] as const)(
    'grants %s once per event using agreed part-time hours',
    (kind, days) => {
      expect(
        eventLeaveEntitlement(
          kind,
          new Date('2020-01-01'),
          new Date('2026-01-01'),
          1200,
        ),
      ).toEqual({ grantedMinutes: days * 240, paidPercent: 100 });
    },
  );
  it('grants 14 marriage leave days when the leave can still be taken after 2026-10-01', () => {
    expect(marriageLeaveDays(new Date('2026-10-01T00:00:00+08:00'))).toBe(8);
    expect(marriageLeaveDays(new Date('2026-10-02T00:00:00+08:00'))).toBe(14);
  });
  it('uses full calendar days for maternity and applies the six-month boundary', () => {
    const hired = new Date('2025-09-01T00:00:00+08:00');
    expect(
      eventLeaveEntitlement(
        'maternity',
        hired,
        new Date('2026-02-28T00:00:00+08:00'),
        1200,
      ),
    ).toEqual({ grantedMinutes: 98 * 1440, paidPercent: 50 });
    expect(
      eventLeaveEntitlement(
        'maternity',
        hired,
        new Date('2026-03-01T00:00:00+08:00'),
        1200,
      ).paidPercent,
    ).toBe(100);
  });
  it.each([
    // 1/1 當天仍在第 8 週的最後一天
    ['maternity', '2026-11-07', '2026-11-07', 98],
    ['maternity', '2026-11-06', '2026-11-06', 56],
    ['miscarriage7', '2026-12-26', '2026-12-26', 14],
    ['miscarriage7', '2026-12-25', '2026-12-25', 7],
    ['miscarriage5', '2026-12-28', '2026-12-28', 10],
    ['miscarriage5', '2026-12-27', '2026-12-27', 5],
    // 1/1 是分娩當日起的第 15 日
    ['paternity', '2026-12-18', '2026-12-01', 14],
    ['paternity', '2026-12-17', '2026-12-01', 7],
    ['miscarriage28', '2026-01-01', '2026-01-01', 28],
  ] as const)(
    'applies the 2027 days to %s with event %s and start %s: %i days',
    (kind, eventDate, startsAt, days) => {
      expect(
        parenthoodLeaveDays(kind, {
          eventDate: new Date(`${eventDate}T00:00:00+08:00`),
          startsAt: new Date(`${startsAt}T00:00:00+08:00`),
        }),
      ).toBe(days);
    },
  );
  it('pays miscarriage leave under three months only under the 2027 rules', () => {
    const paidPercent = (hired: string, days?: number) =>
      eventLeaveEntitlement(
        'miscarriage5',
        new Date(hired),
        new Date('2027-01-10T00:00:00+08:00'),
        2400,
        days,
      ).paidPercent;
    expect(paidPercent('2026-01-01')).toBe(100);
    expect(paidPercent('2026-10-01')).toBe(50);
    expect(paidPercent('2026-01-01', 5)).toBe(0);
  });
  it('grants 60 unpaid childcare days regardless of weekly hours', () => {
    expect(
      eventLeaveEntitlement(
        'childcare',
        new Date('2020-01-01'),
        new Date('2027-01-01'),
        1200,
      ),
    ).toEqual({ grantedMinutes: 60 * 480, paidPercent: 0 });
  });
  it('allows an early return only after the first eight weeks of maternity leave', () => {
    const at = (date: string) => new Date(`${date}T00:00:00+08:00`);
    const maternity = {
      caseStartsAt: at('2027-01-10'),
      startsAt: at('2027-01-10'),
      endsAt: at('2027-04-18'),
    };
    expect(earliestReturn('maternity', maternity)).toEqual(at('2027-03-07'));
    expect(
      earliestReturn('maternity', { ...maternity, endsAt: at('2027-03-07') }),
    ).toBeNull();
    expect(earliestReturn('miscarriage28', maternity)).toEqual(
      at('2027-01-11'),
    );
    expect(
      earliestReturn('maternity', {
        caseStartsAt: at('2026-10-01'),
        startsAt: at('2026-10-01'),
        endsAt: at('2026-11-26'),
      }),
    ).toBeNull();
    expect(earliestReturn('paternity', maternity)).toBeNull();
  });
  it('rejects partial calendar days and accepts cross-year periods', () => {
    expect(
      calendarLeaveMinutes(
        new Date('2025-12-31T00:00:00+08:00'),
        new Date('2026-01-02T00:00:00+08:00'),
      ),
    ).toBe(2880);
    expect(
      calendarLeaveMinutes(
        new Date('2025-12-31T09:00:00+08:00'),
        new Date('2026-01-02T09:00:00+08:00'),
      ),
    ).toBe(0);
  });
});
