import { openingCalendar } from '../common/utils/opening-hours.js';

import { businessDayOf } from './offer-daily-limit.js';

const at = (local: string) => new Date(`${local}+08:00`).getTime();

describe('businessDayOf', () => {
  it('belongs to the day before until halfway through the closing gap', () => {
    const businessDay = businessDayOf(openingCalendar('Mo-Su 07:00-22:00', []));

    expect(businessDay.of(at('2026-09-01T02:29'))).toBe('2026-08-31');
    expect(businessDay.startOf(at('2026-09-01T02:29'))).toEqual(
      new Date(at('2026-08-31T02:30')),
    );
    expect(businessDay.of(at('2026-09-01T02:30'))).toBe('2026-09-01');
    expect(businessDay.startOf(at('2026-09-01T23:59'))).toEqual(
      new Date(at('2026-09-01T02:30')),
    );
  });

  it('starts the next day before midnight when the store closes early', () => {
    const businessDay = businessDayOf(
      openingCalendar('Mo-Su 07:00-22:00', [
        {
          openingHours: 'Mo-Su 11:00-15:00',
          validFrom: '2026-09-01',
          validThrough: '2026-09-01',
        },
      ]),
    );

    expect(businessDay.of(at('2026-09-01T22:59'))).toBe('2026-09-01');
    expect(businessDay.of(at('2026-09-01T23:00'))).toBe('2026-09-02');
    expect(businessDay.startOf(at('2026-09-02T01:00'))).toEqual(
      new Date(at('2026-09-01T23:00')),
    );
  });

  it('starts at 04:00 for a store without opening hours', () => {
    const businessDay = businessDayOf(openingCalendar(null, []));

    expect(businessDay.of(at('2026-09-01T03:59'))).toBe('2026-08-31');
    expect(businessDay.of(at('2026-09-01T04:00'))).toBe('2026-09-01');
  });
});
