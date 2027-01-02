import type { attendanceEmployee } from '../db/schema/attendance.js';
import type { PayrollTerms } from '../db/schema/payroll.js';

import { terminationPay } from './severance.js';
import { taiwan2026 } from './taiwan-rules.fixture.js';

const dollars = (amount: number) => BigInt(amount) * 100n;

const pay = (
  employee: Partial<typeof attendanceEmployee.$inferSelect>,
  overrides: Partial<Parameters<typeof terminationPay>[0]> = {},
) =>
  terminationPay({
    averageWage: { numerator: dollars(30000) * 6n * 30n, denominator: 182n },
    employee: {
      hiredAt: new Date('2022-04-01T00:00:00+08:00'),
      terminationNoticedAt: new Date('2026-03-01T00:00:00+08:00'),
      terminationReason: 'layoff',
      ...employee,
    } as typeof attendanceEmployee.$inferSelect,
    exemptTaxCents: dollars(2000),
    nonResident: false,
    pensionScheme: true,
    table: taiwan2026.withholdingTable,
    terminatedAt: new Date('2026-04-01T00:00:00+08:00'),
    terms: {
      allowanceCents: '0',
      salaryCents: '90000000',
      salaryType: 'monthly',
    } as PayrollTerms,
    weeklyMinutes: 2400,
    ...overrides,
  });

describe('資遣費、預告工資與退職所得扣繳', () => {
  it('年資 4 年給 2 個月平均工資，超過免稅額的部分扣 6%', () => {
    // 免稅 206,000 ×4 = 824,000 元；414,000 ×4 = 1,656,000 元以內減半課稅
    // (1,656,000 − 824,000) ÷ 2 + (1,800,000 − 1,656,000) = 560,000 元
    expect(pay({})).toEqual({
      severancePayCents: '180000000',
      noticePayCents: '0',
      retirementIncomeCents: '56000000',
      retirementWithholdingCents: '3360000',
    });
  });

  // https://www.mol.gov.tw/1607/28690/2282/2284/2290/7111/post
  it.each([
    [
      '滿 6 個月，等於工資總額除以 6',
      '2024-07-01',
      '2026-07-01',
      288000,
      181,
      48000,
    ],
    [
      '未滿 6 個月，除以各月日數占比的合計',
      '2026-03-10',
      '2026-06-29',
      134348,
      111,
      5569,
    ],
  ])('%s', (_, hired, terminated, totalWages, days, expected) => {
    expect(
      pay(
        { hiredAt: new Date(`${hired}T00:00:00+08:00`) },
        {
          averageWage: {
            numerator: dollars(totalWages),
            denominator: BigInt(days),
          },
          terminatedAt: new Date(`${terminated}T00:00:00+08:00`),
        },
      ).severancePayCents,
    ).toBe(String(expected * 100));
  });

  it('非居住者扣 18%', () => {
    expect(pay({}, { nonResident: true }).retirementWithholdingCents).toBe(
      '10080000',
    );
  });

  it('資遣費最多給 6 個月', () => {
    expect(
      pay({ hiredAt: new Date('2010-04-01T00:00:00+08:00') }).severancePayCents,
    ).toBe('540000000');
  });

  it('雇主違約時只給資遣費，自願離職都不給', () => {
    expect(
      pay({ terminationNoticedAt: null, terminationReason: 'employerBreach' }),
    ).toMatchObject({ noticePayCents: '0', severancePayCents: '180000000' });
    expect(
      pay({ terminationNoticedAt: null, terminationReason: 'resignation' }),
    ).toMatchObject({ noticePayCents: '0', severancePayCents: '0' });
  });

  it('滿 3 年要在 30 天前預告，沒預告就補 30 天', () => {
    expect(pay({ terminationNoticedAt: null }).noticePayCents).toBe('90000000');
  });

  it('時薪員工的預告工資含固定津貼', () => {
    // (200 元 × 8 小時 + 3,000 元 ÷ 30) × 30 天
    expect(
      pay(
        { terminationNoticedAt: null },
        {
          averageWage: { numerator: 0n, denominator: 1n },
          terms: {
            allowanceCents: '300000',
            salaryCents: '20000',
            salaryType: 'hourly',
          } as PayrollTerms,
        },
      ).noticePayCents,
    ).toBe('5100000');
  });
});
