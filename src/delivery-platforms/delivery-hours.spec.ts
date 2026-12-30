import { toDeliveryHours } from './delivery-hours.js';

const MONDAY = new Date('2027-01-04T10:00:00+08:00');

const org = (overrides = {}) => ({
  closedAt: null,
  comingSoon: false,
  openingDate: null,
  openingHours: 'Mo-Fr 09:00-12:00,13:00-18:00',
  ...overrides,
});

describe('toDeliveryHours', () => {
  it('列出一週七天的時段，公休日為空', () => {
    const { exceptions, weekly } = toDeliveryHours(org(), [], MONDAY);

    expect(weekly.map(({ day }) => day)).toEqual([
      'Mo',
      'Tu',
      'We',
      'Th',
      'Fr',
      'Sa',
      'Su',
    ]);
    expect(weekly[0].periods).toEqual([
      { end: '12:00', start: '09:00' },
      { end: '18:00', start: '13:00' },
    ]);
    expect(weekly[5].periods).toEqual([]);
    expect(exceptions).toEqual([]);
  });

  it('跨夜的時段拆成兩天，整天營業以 23:59 結尾', () => {
    const overnight = toDeliveryHours(
      org({ openingHours: 'Sa 18:00-02:00' }),
      [],
      MONDAY,
    ).weekly;

    expect(overnight[5].periods).toEqual([{ end: '23:59', start: '18:00' }]);
    expect(overnight[6].periods).toEqual([{ end: '02:00', start: '00:00' }]);
    expect(
      toDeliveryHours(org({ openingHours: null }), [], MONDAY).weekly[0]
        .periods,
    ).toEqual([{ end: '23:59', start: '00:00' }]);
  });

  it('只列出和平常不同的特殊營業日', () => {
    const { exceptions } = toDeliveryHours(
      org(),
      [
        {
          openingHours: null,
          validFrom: '2027-01-08',
          validThrough: '2027-01-10',
        },
        {
          openingHours: 'Mo-Su 10:00-15:00',
          validFrom: '2027-01-16',
          validThrough: '2027-01-16',
        },
      ],
      MONDAY,
    );

    // 1/9、1/10 是週末，本來就公休
    expect(exceptions).toEqual([
      { date: '2027-01-08', periods: [] },
      { date: '2027-01-16', periods: [{ end: '15:00', start: '10:00' }] },
    ]);
  });

  it('開幕前與停業後都不營業', () => {
    const beforeOpening = toDeliveryHours(
      org({ comingSoon: true, openingDate: '2027-01-06' }),
      [],
      MONDAY,
    ).exceptions;
    const closed = toDeliveryHours(org({ closedAt: MONDAY }), [], MONDAY);

    expect(beforeOpening).toEqual([
      { date: '2027-01-04', periods: [] },
      { date: '2027-01-05', periods: [] },
    ]);
    expect(closed.exceptions.length).toBeGreaterThan(40);
    expect(closed.exceptions.every(({ periods }) => !periods.length)).toBe(
      true,
    );
  });
});
