import type { PayrollTerms } from '../db/schema/payroll.js';

import { calculatePayroll, payrollPeriod } from './payroll-calculation.js';
import { taiwan2026 } from './taiwan-rules.fixture.js';

const terms: PayrollTerms = {
  salaryType: 'hourly',
  salaryCents: '24000',
  allowanceCents: '0',
  otherDeductionCents: '0',
  sourceNote: 'Verified test fixture',
};
describe('Taiwan general payroll arithmetic', () => {
  it('computes ordinary overtime using exact rational arithmetic', () => {
    const result = calculatePayroll(
      taiwan2026,
      terms,
      [{ seconds: 10 * 3600, dayKind: 'workday' }],
      0,
    );
    expect(result.grossCents).toBe('256000');
    expect(result.netCents).toBe('256000');
  });
  it('calculates rest-day overtime and holiday work separately', () => {
    const rest = calculatePayroll(
      taiwan2026,
      terms,
      [{ seconds: 10 * 3600, dayKind: 'restDay' }],
      0,
    );
    expect(rest.grossCents).toBe('384000');
    const holiday = calculatePayroll(
      taiwan2026,
      { ...terms, salaryType: 'monthly', salaryCents: '5760000' },
      [{ seconds: 4 * 3600, dayKind: 'holiday' }],
      0,
    );
    expect(
      holiday.lines.find((line) => line.code === 'holidayPay')?.amountCents,
    ).toBe('192000');
  });
  it.each([
    // 跨月的 8 小時班，兩個月合計為一日工資 192,000 分的一半
    ['holiday', 0, 0, 2, 8, '24000'],
    ['holiday', 0, 2, 6, 8, '72000'],
    // 已出勤 8 小時，之後 2 小時病假照加班倍數的一半
    ['holiday', 8, 0, 2, 10, '32000'],
    ['regularLeave', 0, 0, 8, 8, '96000'],
    ['regularLeave', 8, 0, 2, 10, '48000'],
    ['restDay', 0, 0, 8, 8, '152000'],
  ])(
    'pays half the premium of a %s shift for sick leave: worked %i, offset %i, sick %i of %i hours',
    (dayKind, worked, offset, sick, shift, expected) => {
      const { lines } = calculatePayroll(
        taiwan2026,
        { ...terms, salaryType: 'monthly', salaryCents: '5760000' },
        [
          {
            seconds: worked * 3600,
            dayKind,
            dayOffSick: {
              seconds: sick * 3600,
              offsetSeconds: offset * 3600,
              paidSeconds: sick * 1800,
              shiftSeconds: shift * 3600,
            },
          },
        ],
        0,
      );
      expect(
        lines.find(({ code }) => code === 'dayOffSickPay')?.amountCents,
      ).toBe(expected);
    },
  );
  it('does not deduct employer contributions from employee pay', () => {
    const result = calculatePayroll(
      taiwan2026,
      terms,
      [{ seconds: 8 * 3600, dayKind: 'workday' }],
      0,
    );
    expect(result.netCents).toBe(result.grossCents);
  });
  it('blocks unknown day classifications and negative net pay', () => {
    expect(
      calculatePayroll(
        taiwan2026,
        terms,
        [{ seconds: 3600, dayKind: 'unknown' }],
        0,
      ).blockers,
    ).toContain('unsupportedDayKind');
    expect(
      calculatePayroll(
        taiwan2026,
        { ...terms, otherDeductionCents: '100' },
        [],
        0,
      ).blockers,
    ).toContain('negativeNetPay');
  });
  it('flags wages below the 2026 minimum and excessive hours', () => {
    const result = calculatePayroll(
      taiwan2026,
      { ...terms, salaryCents: '19500' },
      [{ seconds: 13 * 3600, dayKind: 'workday' }],
      0,
    );
    expect(result.blockers).toContain('belowMinimumWage');
    expect(result.violations).toContain('dailyHoursExceeded');
  });
});

describe('Taipei payroll periods', () => {
  it.each([
    ['2026-02', '2026-02-28T16:00:00.000Z'],
    ['2026-04', '2026-04-30T16:00:00.000Z'],
    ['2026-12', '2026-12-31T16:00:00.000Z'],
  ])('ends %s at the next local month boundary', (month, expected) => {
    expect(payrollPeriod(month).end.toISOString()).toBe(expected);
  });
});
