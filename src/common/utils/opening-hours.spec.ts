import {
  isValidOpeningHours,
  isWithinOpeningHours,
  openingCalendar,
  type SpecialOpeningHours,
} from './opening-hours.js';

const at = (local: string) => new Date(`${local}+08:00`);

const getMinutesUntilClose = (value: string | null, time: Date) =>
  openingCalendar(value, []).minutesUntilClose(time);

describe('opening hours', () => {
  const hours = 'Mo-Fr 09:00-18:00\nSa 10:00-14:00';

  it('weekday inside', () => {
    expect(isWithinOpeningHours(hours, at('2026-08-31T09:00'))).toBe(true);
    expect(isWithinOpeningHours(hours, at('2026-08-31T17:59'))).toBe(true);
  });

  it('weekday outside', () => {
    expect(isWithinOpeningHours(hours, at('2026-08-31T08:59'))).toBe(false);
    expect(isWithinOpeningHours(hours, at('2026-08-31T18:00'))).toBe(false);
  });

  it('saturday and sunday', () => {
    expect(isWithinOpeningHours(hours, at('2026-09-05T10:00'))).toBe(true);
    expect(isWithinOpeningHours(hours, at('2026-09-05T14:00'))).toBe(false);
    expect(isWithinOpeningHours(hours, at('2026-09-06T12:00'))).toBe(false);
  });

  it('empty means always open', () => {
    expect(isWithinOpeningHours(null, at('2026-09-06T03:00'))).toBe(true);
    expect(isWithinOpeningHours('', at('2026-09-06T03:00'))).toBe(true);
  });

  it('minutes until close', () => {
    expect(getMinutesUntilClose(hours, at('2026-08-31T09:00'))).toBe(9 * 60);
  });

  it('a closed store has no minutes left', () => {
    expect(getMinutesUntilClose(hours, at('2026-09-06T12:00'))).toBe(0);
    expect(getMinutesUntilClose(hours, at('2026-08-31T18:00'))).toBe(0);
  });

  it('empty means never closing', () => {
    expect(getMinutesUntilClose(null, at('2026-09-06T03:00'))).toBe(Infinity);
    expect(getMinutesUntilClose('', at('2026-09-06T03:00'))).toBe(Infinity);
  });

  it('comma day list', () => {
    expect(
      isWithinOpeningHours('Mo,We 09:00-18:00', at('2026-08-31T10:00')),
    ).toBe(true);
    expect(
      isWithinOpeningHours('Mo,We 09:00-18:00', at('2026-09-01T10:00')),
    ).toBe(false);
  });

  it('mixed day list', () => {
    const mixed = 'Mo-Fr,Su 09:00-18:00';
    expect(isWithinOpeningHours(mixed, at('2026-08-31T10:00'))).toBe(true);
    expect(isWithinOpeningHours(mixed, at('2026-09-06T10:00'))).toBe(true);
    expect(isWithinOpeningHours(mixed, at('2026-09-05T10:00'))).toBe(false);
  });

  it('multiple ranges on one line', () => {
    const split = 'Mo-Fr 09:00-12:00,13:00-18:00';
    expect(isWithinOpeningHours(split, at('2026-08-31T11:00'))).toBe(true);
    expect(isWithinOpeningHours(split, at('2026-08-31T12:30'))).toBe(false);
    expect(isWithinOpeningHours(split, at('2026-08-31T17:00'))).toBe(true);
    expect(getMinutesUntilClose(split, at('2026-08-31T11:00'))).toBe(60);
  });

  it('an unreadable line voids the whole value instead of closing the store', () => {
    const broken = 'Mo-Fr 09:00-18:00\nSa 25:00-30:00';
    expect(isValidOpeningHours(broken)).toBe(false);
    expect(isWithinOpeningHours(broken, at('2026-08-31T03:00'))).toBe(true);
  });

  it('validates the format', () => {
    expect(isValidOpeningHours('Mo-Fr,Su 09:00-12:00,13:00-18:00')).toBe(true);
    expect(isValidOpeningHours('')).toBe(true);
    expect(isValidOpeningHours('07:00-11:00')).toBe(false);
    expect(isValidOpeningHours('Mo-Su 18:00-02:00')).toBe(true);
    expect(isValidOpeningHours('Fr-Mo 09:00-18:00')).toBe(false);
  });

  it('days without a time range mean open all day', () => {
    const weekdays = 'Mo-Fr';
    expect(isValidOpeningHours(weekdays)).toBe(true);
    expect(isWithinOpeningHours(weekdays, at('2026-08-31T00:00'))).toBe(true);
    expect(isWithinOpeningHours(weekdays, at('2026-09-04T23:59'))).toBe(true);
    expect(isWithinOpeningHours(weekdays, at('2026-09-05T00:00'))).toBe(false);
    expect(getMinutesUntilClose(weekdays, at('2026-08-31T10:00'))).toBe(
      4 * 24 * 60 + 14 * 60,
    );
  });

  it('overnight range runs into the next day', () => {
    const overnight = 'Mo-Su 22:00-02:00';
    expect(isWithinOpeningHours(overnight, at('2026-08-31T23:30'))).toBe(true);
    expect(isWithinOpeningHours(overnight, at('2026-08-31T01:00'))).toBe(true);
    expect(isWithinOpeningHours(overnight, at('2026-08-31T02:00'))).toBe(false);
    expect(isWithinOpeningHours(overnight, at('2026-08-31T12:00'))).toBe(false);
    expect(getMinutesUntilClose(overnight, at('2026-08-31T23:30'))).toBe(150);
    expect(getMinutesUntilClose(overnight, at('2026-08-31T01:00'))).toBe(60);
  });

  it('overnight tail only reaches days that follow a listed day', () => {
    const monday = 'Mo 22:00-02:00';
    expect(isWithinOpeningHours(monday, at('2026-09-01T01:00'))).toBe(true);
    expect(isWithinOpeningHours(monday, at('2026-09-02T01:00'))).toBe(false);
  });

  it('00:00-00:00 means open all day', () => {
    const allDay = 'Mo-Su 00:00-00:00';
    expect(isValidOpeningHours(allDay)).toBe(true);
    expect(isWithinOpeningHours(allDay, at('2026-08-31T00:00'))).toBe(true);
    expect(isWithinOpeningHours(allDay, at('2026-08-31T23:59'))).toBe(true);
    expect(getMinutesUntilClose(allDay, at('2026-08-31T23:59'))).toBe(Infinity);

    const weekdaysOnly = 'Mo-Fr 00:00-00:00';
    expect(isWithinOpeningHours(weekdaysOnly, at('2026-09-04T23:59'))).toBe(
      true,
    );
    expect(isWithinOpeningHours(weekdaysOnly, at('2026-09-05T00:00'))).toBe(
      false,
    );
  });

  it('a store that never closes has unlimited minutes', () => {
    expect(getMinutesUntilClose('Mo-Su', at('2026-08-31T23:45'))).toBe(
      Infinity,
    );
    expect(
      getMinutesUntilClose('Mo-Fr 07:00-23:00\nSa-Su', at('2026-09-05T10:00')),
    ).toBe(38 * 60);
  });

  it('finds the close time across more contiguous segments than days', () => {
    expect(
      getMinutesUntilClose(
        'Mo-Fr 00:00-08:00,08:00-00:00',
        at('2026-08-31T00:00'),
      ),
    ).toBe(5 * 24 * 60);
  });

  it('rejects a value with an unreasonable number of ranges', () => {
    const ranges = (count: number) =>
      `Mo ${Array.from({ length: count }, () => '09:00-10:00').join(',')}`;

    expect(isValidOpeningHours(ranges(100))).toBe(true);
    expect(isValidOpeningHours(ranges(101))).toBe(false);
  });
});

describe('opening calendar', () => {
  const weekly = 'Mo-Fr 09:00-18:00\nSa 10:00-14:00';

  it('follows the week on days without a special entry', () => {
    const calendar = openingCalendar(weekly, [
      {
        openingHours: null,
        validFrom: '2026-09-02',
        validThrough: '2026-09-02',
      },
    ]);

    expect(calendar.isOpenAt(at('2026-08-31T09:00'))).toBe(true);
    expect(calendar.isOpenAt(at('2026-08-31T18:00'))).toBe(false);
    expect(calendar.minutesUntilClose(at('2026-08-31T09:00'))).toBe(9 * 60);
  });

  it('tells whether a day has any opening hours', () => {
    const calendar = openingCalendar(weekly, [
      {
        openingHours: null,
        validFrom: '2026-09-02',
        validThrough: '2026-09-02',
      },
    ]);
    const dayNumber = (date: string) =>
      Date.parse(date) / (24 * 60 * 60 * 1000);

    expect(calendar.isOpenOn(dayNumber('2026-09-01'))).toBe(true);
    expect(calendar.isOpenOn(dayNumber('2026-09-02'))).toBe(false);
    expect(calendar.isOpenOn(dayNumber('2026-09-05'))).toBe(true);
    expect(calendar.isOpenOn(dayNumber('2026-09-06'))).toBe(false);
    expect(openingCalendar(null, []).isOpenOn(dayNumber('2026-09-06'))).toBe(
      true,
    );
  });

  it('gives the first opening and last closing time of a day', () => {
    const calendar = openingCalendar(
      'Mo 08:00-12:00,17:00-02:00\nWe 09:00-18:00',
      [],
    );
    const spanOn = (date: string) => {
      const span = calendar.openingSpan(
        Date.parse(date) / (24 * 60 * 60 * 1000),
      );
      return (
        span && {
          closesAt: new Date(span.closesAt),
          opensAt: new Date(span.opensAt),
        }
      );
    };

    expect(spanOn('2026-08-31')).toEqual({
      closesAt: at('2026-09-01T02:00'),
      opensAt: at('2026-08-31T08:00'),
    });
    expect(spanOn('2026-09-01')).toBeNull();
    expect(spanOn('2026-09-02')).toEqual({
      closesAt: at('2026-09-02T18:00'),
      opensAt: at('2026-09-02T09:00'),
    });
  });

  it('lists each opening interval that starts on a day', () => {
    const calendar = openingCalendar('Mo-Su 11:00-14:00,18:00-02:00', [
      {
        openingHours: null,
        validFrom: '2026-09-02',
        validThrough: '2026-09-02',
      },
    ]);
    const intervalsOn = (date: string) =>
      calendar.openingIntervals(Date.parse(date) / (24 * 60 * 60 * 1000));

    expect(intervalsOn('2026-09-01')).toEqual([
      { closesAt: at('2026-09-01T14:00'), opensAt: at('2026-09-01T11:00') },
      { closesAt: at('2026-09-02T02:00'), opensAt: at('2026-09-01T18:00') },
    ]);
    expect(intervalsOn('2026-09-02')).toEqual([]);
  });

  it('closes the whole day for a special entry without hours', () => {
    const calendar = openingCalendar(weekly, [
      {
        openingHours: null,
        validFrom: '2026-09-01',
        validThrough: '2026-09-02',
      },
    ]);

    expect(calendar.isOpenAt(at('2026-09-01T10:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-02T10:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-03T10:00'))).toBe(true);
    expect(calendar.minutesUntilClose(at('2026-09-01T10:00'))).toBe(0);
  });

  it('replaces the week with the special hours', () => {
    const calendar = openingCalendar(weekly, [
      {
        openingHours: 'Mo-Su 10:00-15:00',
        validFrom: '2026-09-01',
        validThrough: '2026-09-01',
      },
    ]);

    expect(calendar.isOpenAt(at('2026-09-01T09:30'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-01T14:00'))).toBe(true);
    expect(calendar.isOpenAt(at('2026-09-01T16:00'))).toBe(false);
    expect(calendar.minutesUntilClose(at('2026-09-01T14:00'))).toBe(60);
  });

  it('closes the weekdays a special entry does not list', () => {
    const calendar = openingCalendar(weekly, [
      {
        openingHours: 'Sa-Su 11:00-13:00',
        validFrom: '2026-09-05',
        validThrough: '2026-09-08',
      },
    ]);

    expect(calendar.isOpenAt(at('2026-09-05T10:30'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-05T12:00'))).toBe(true);
    expect(calendar.isOpenAt(at('2026-09-06T12:00'))).toBe(true);
    expect(calendar.isOpenAt(at('2026-09-07T12:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-08T12:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-09T12:00'))).toBe(true);
  });

  it('runs the overnight tail of the day before into a special day', () => {
    const calendar = openingCalendar('Mo-Su 22:00-02:00', [
      {
        openingHours: null,
        validFrom: '2026-09-01',
        validThrough: '2026-09-01',
      },
    ]);

    expect(calendar.isOpenAt(at('2026-09-01T01:00'))).toBe(true);
    expect(calendar.isOpenAt(at('2026-09-01T23:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-02T01:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-02T23:00'))).toBe(true);
    expect(calendar.minutesUntilClose(at('2026-08-31T23:00'))).toBe(180);
  });

  it('stays open all day without weekly hours, except on a closed special day', () => {
    const calendar = openingCalendar(null, [
      {
        openingHours: null,
        validFrom: '2026-09-01',
        validThrough: '2026-09-01',
      },
    ]);

    expect(calendar.isOpenAt(at('2026-08-31T03:00'))).toBe(true);
    expect(calendar.isOpenAt(at('2026-09-01T03:00'))).toBe(false);
    expect(calendar.isOpenAt(at('2026-09-02T00:00'))).toBe(true);
    expect(calendar.minutesUntilClose(at('2026-08-31T10:00'))).toBe(14 * 60);
    expect(calendar.minutesUntilClose(at('2026-09-02T00:00'))).toBe(Infinity);
  });

  it('gives up on special days whose dates cannot be read', () => {
    const calendar = openingCalendar('Mo-Su', [
      { openingHours: null, validFrom: 'soon', validThrough: 'later' },
    ]);

    expect(calendar.isOpenAt(at('2026-08-31T10:00'))).toBe(true);
    expect(calendar.minutesUntilClose(at('2026-08-31T10:00'))).toBe(Infinity);
  });

  it('stops counting once the cutoff is reached on a years-long all-day special range', () => {
    const calendar = openingCalendar('Mo-Fr 09:00-18:00', [
      {
        openingHours: 'Mo-Su',
        validFrom: '2026-09-01',
        validThrough: '9999-12-31',
      },
    ]);
    expect(calendar.minutesUntilClose(at('2026-09-01T10:00'), 43_200)).toBe(
      14 * 60 + 30 * 24 * 60,
    );
  });

  it('gives the exact minutes when the store closes before the cutoff', () => {
    const calendar = openingCalendar(weekly, []);

    expect(calendar.minutesUntilClose(at('2026-08-31T17:00'), 120)).toBe(60);
  });

  it('is closed for the rest of the day only after the last segment of that day', () => {
    const calendar = openingCalendar(weekly, [
      {
        openingHours: 'Mo-Su 10:00-12:00,15:00-17:00',
        validFrom: '2026-09-01',
        validThrough: '2026-09-01',
      },
    ]);

    expect(calendar.isClosedForRestOfDay(at('2026-09-01T09:00'))).toBe(false);
    expect(calendar.isClosedForRestOfDay(at('2026-09-01T11:00'))).toBe(false);
    expect(calendar.isClosedForRestOfDay(at('2026-09-01T13:00'))).toBe(false);
    expect(calendar.isClosedForRestOfDay(at('2026-09-01T17:00'))).toBe(true);
    expect(calendar.isClosedForRestOfDay(at('2026-08-31T20:00'))).toBe(true);
    expect(
      openingCalendar(null, []).isClosedForRestOfDay(at('2026-09-01T23:59')),
    ).toBe(false);
  });
});

describe('business day start', () => {
  const startOf = (
    weekly: string | null,
    date: string,
    specials: SpecialOpeningHours[] = [],
  ) =>
    new Date(
      openingCalendar(weekly, specials).businessDayStart(
        Date.parse(date) / (24 * 60 * 60 * 1000),
      ),
    );

  it('falls halfway between closing the night before and opening', () => {
    expect(startOf('Mo-Su 07:00-22:00', '2026-09-01')).toEqual(
      at('2026-09-01T02:30'),
    );
  });

  it('counts an overnight range from where it ends the next morning', () => {
    expect(startOf('Mo-Su 10:00-14:00,18:00-02:00', '2026-09-01')).toEqual(
      at('2026-09-01T06:00'),
    );
  });

  it('takes midnight as closing after a closed day', () => {
    expect(startOf('Mo-Sa 10:00-20:00', '2026-09-07')).toEqual(
      at('2026-09-07T05:00'),
    );
  });

  it('takes the next midnight as opening on a closed day', () => {
    expect(startOf('Mo-Sa 10:00-20:00', '2026-09-06')).toEqual(
      at('2026-09-06T10:00'),
    );
  });

  it('follows the special hours of both days', () => {
    const specials = [
      {
        openingHours: 'Mo-Su 11:00-15:00',
        validFrom: '2026-09-01',
        validThrough: '2026-09-01',
      },
    ];

    expect(startOf('Mo-Su 07:00-22:00', '2026-09-01', specials)).toEqual(
      at('2026-09-01T04:30'),
    );
    expect(startOf('Mo-Su 07:00-22:00', '2026-09-02', specials)).toEqual(
      at('2026-09-01T23:00'),
    );
  });

  it('starts at 04:00 without a closing gap', () => {
    expect(startOf(null, '2026-09-01')).toEqual(at('2026-09-01T04:00'));
    expect(startOf('Mo-Su 00:00-00:00', '2026-09-01')).toEqual(
      at('2026-09-01T04:00'),
    );
    expect(startOf('Mo-Su 06:00-12:00,11:00-06:00', '2026-09-01')).toEqual(
      at('2026-09-01T04:00'),
    );
  });

  it('asks for the start of a day without a closing gap', () => {
    const calendar = openingCalendar(
      'Mo-Su 07:00-22:00',
      [
        {
          openingHours: 'Mo-Su 00:00-00:00',
          validFrom: '2026-09-01',
          validThrough: '2026-09-02',
        },
      ],
      () => 3 * 60,
    );
    const dayNumberOf = (date: string) =>
      Date.parse(date) / (24 * 60 * 60 * 1000);

    expect(
      new Date(calendar.businessDayStart(dayNumberOf('2026-09-01'))),
    ).toEqual(at('2026-08-31T23:00'));
    expect(
      new Date(calendar.businessDayStart(dayNumberOf('2026-09-02'))),
    ).toEqual(at('2026-09-02T03:00'));
    expect(calendar.hasClosingGap(dayNumberOf('2026-09-02'))).toBe(false);
    expect(calendar.hasClosingGap(dayNumberOf('2026-09-03'))).toBe(true);
  });
});
