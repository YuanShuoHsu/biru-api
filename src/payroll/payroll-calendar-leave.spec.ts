import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { calendarLeaveDailyFloor, calendarLeavePay } from './payroll-period.js';
import { PayrollRulesService } from './payroll-rules.service.js';
import { PayrollService } from './payroll.service.js';
import { averageDailyWage } from './severance.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const at = (date: string) => new Date(`${date}T00:00:00+08:00`);

describe('產假期間的月薪', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PayrollService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PayrollService(
      db as unknown as DrizzleDB,
      new PayrollRulesService(db as unknown as DrizzleDB),
      {} as never,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email) values
         ('owner', 'Owner', 'Owner', 'owner@example.com'),
         ('amy', 'Amy', 'Amy', 'amy@example.com');
       insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date) values
         ('amy', 'org', 'amy', '2025-01-01T00:00:00+08:00', '1990-01-01');
       insert into attendance_leave_type (id, organization_id, statutory_kind, name) values
         ('maternity', 'org', 'maternity', '產假'),
         ('parental', 'org', 'parental', '育嬰留職停薪'),
         ('injury', 'org', 'occupationalInjury', '公傷病假')
         on conflict do nothing;`,
    );
  }, 60_000);

  const clear = async () => {
    await db.delete(schema.payrollStatement);
    await db.delete(schema.attendanceRequest);
    await db.delete(schema.attendanceLeaveCase);
    await db.delete(schema.payrollTerms);
  };

  afterEach(clear);

  afterAll(async () => {
    await client.close();
  });

  const publishBonusMonth = () =>
    db.insert(schema.payrollStatement).values({
      id: '2026-12',
      organizationId: 'org',
      employeeId: 'amy',
      employeeName: 'Amy',
      month: '2026-12',
      idempotencyKey: '2026-12',
      status: 'published',
      paidOn: '2027-01-05',
      reason: 'x',
      createdBy: 'owner',
      snapshot: {
        grossCents: '5100000',
        lines: [
          { code: 'basePay', amountCents: '4800000' },
          { code: 'otherWage', amountCents: '300000' },
        ],
      } as unknown as schema.PayrollSnapshot,
    });

  const pay = async (
    month: string,
    [from, to]: [string, string],
    {
      monthlyProration,
      paidPercent = 100,
      dailyPayCents = '160000',
      unpaidUntil,
      withBonus = false,
      leaveTypeId = 'maternity',
      eventOn = from,
      raises = [],
      salaryType = 'monthly',
      raisedSalaryType = salaryType,
      allowanceCents = '0',
      salaryCents = '4800000',
    }: {
      monthlyProration?: 'calendarDays' | 'thirtyDays';
      paidPercent?: number;
      dailyPayCents?: string;
      unpaidUntil?: string;
      withBonus?: boolean;
      leaveTypeId?: string;
      eventOn?: string;
      raises?: [string, string][];
      salaryType?: 'hourly' | 'monthly';
      raisedSalaryType?: 'hourly' | 'monthly';
      allowanceCents?: string;
      salaryCents?: string;
    } = {},
  ) => {
    for (const [index, [effectiveFrom, cents]] of [
      ['2026-12-01', salaryCents],
      ...raises,
    ].entries())
      await service.saveTerms(actor, {
        allowanceCents: index ? '0' : allowanceCents,
        effectiveFrom,
        employeeId: 'amy',
        insurance: {
          employerPercent: 6,
          healthDependents: 0,
          taxMethod: 'resident5',
          voluntaryHealthInsurance: false,
          voluntaryPercent: 0,
          withholdingDependents: 0,
        },
        monthlyProration,
        otherDeductionCents: '0',
        salaryCents: cents,
        salaryType: index ? raisedSalaryType : salaryType,
      });
    const leave = {
      organizationId: 'org',
      employeeId: 'amy',
      leaveTypeId,
      startsAt: at(from),
      endsAt: at(to),
      reason: 'x',
      paidPercent,
    };
    await db.insert(schema.attendanceLeaveCase).values({
      ...leave,
      id: 'case',
      reference: 'R1',
      eventDate: at(eventOn),
      grantedMinutes: 1440 * 98,
      dailyPayCents,
      createdBy: 'owner',
    });
    await db.insert(schema.attendanceRequest).values({
      ...leave,
      id: 'leave',
      kind: 'leave',
      status: 'approved',
      leaveCaseId: 'case',
    });
    if (unpaidUntil) {
      await db.insert(schema.attendanceLeaveCase).values({
        ...leave,
        id: 'parental',
        leaveTypeId: 'parental',
        reference: 'R2',
        eventDate: at(from),
        grantedMinutes: 1440 * 180,
        dailyPayCents: '0',
        createdBy: 'owner',
      });
      await db.insert(schema.attendanceRequest).values({
        ...leave,
        id: 'parental',
        leaveTypeId: 'parental',
        startsAt: at(to),
        endsAt: at(unpaidUntil),
        paidPercent: 0,
        kind: 'leave',
        status: 'approved',
        leaveCaseId: 'parental',
      });
    }
    if (withBonus) await publishBonusMonth();
    const { lines } = await db.transaction(async (tx) => {
      const snapshot = Reflect.get(service, 'snapshot') as (
        ...args: unknown[]
      ) => Promise<{ lines: { code: string; amountCents: string }[] }>;
      return snapshot.call(service, tx, actor, 'amy', month);
    });
    const amount = (code: string) =>
      Number(lines.find((line) => line.code === code)?.amountCents ?? 0) / 100;
    return (
      amount('basePay') -
      amount('leaveDeduction') +
      amount('calendarLeavePay') +
      amount('injuryCompensation')
    );
  };

  it('二月整月請產假時領足月薪', async () => {
    expect(await pay('2027-02', ['2027-01-10', '2027-03-07'])).toBe(48000);
  });

  it('未滿半年的二月整月產假領月薪的一半', async () => {
    expect(
      await pay('2027-02', ['2027-01-10', '2027-03-07'], { paidPercent: 50 }),
    ).toBe(24000);
  });

  it.each([
    ['170000', 48000],
    ['200000', 56000],
  ])(
    '平均日工資 %s 分的二月整月產假只補到月薪，不另外加成',
    async (dailyPayCents, expected) => {
      expect(
        await pay('2027-02', ['2027-01-10', '2027-03-07'], { dailyPayCents }),
      ).toBe(expected);
    },
  );

  it.each([
    ['2027-02', '2027-02-11', 100, 'thirtyDays', 19200],
    ['2027-02', '2027-02-02', 100, 'thirtyDays', 4800],
    ['2027-02', '2027-02-11', 50, 'thirtyDays', 9600],
    ['2027-02', '2027-02-11', 100, 'calendarDays', 17142.86],
    ['2027-03', '2027-03-11', 100, 'thirtyDays', 16000],
    ['2027-04', '2027-04-11', 100, 'thirtyDays', 16000],
  ] as const)(
    '%s 產假到 %s 接留職停薪到下個月（給薪 %i%%、底薪比例 %s）領 %i 元',
    async (month, to, paidPercent, monthlyProration, expected) => {
      expect(
        await pay(month, ['2027-01-10', to], {
          monthlyProration,
          paidPercent,
          unpaidUntil: '2027-06-01',
        }),
      ).toBeCloseTo(expected, 2);
    },
  );

  it.each([
    ['整月', '170000', '2027-02-01', undefined, 100, 51000],
    ['整月，未滿半年減半', '170000', '2027-02-01', undefined, 50, 25500],
    // 48,000 元底薪的 1 天 ÷ 28，加 51,000 元的 27 天 ÷ 28
    [
      '2 日起，依當月日數',
      '170000',
      '2027-02-02',
      'calendarDays',
      100,
      50892.86,
    ],
    // 27 天產假 45,900 元，加底薪 3 天 4,800 元
    ['2 日起，以 30 日計', '170000', '2027-02-02', 'thirtyDays', 100, 50700],
    ['整月，平均工資較高', '200000', '2027-02-01', undefined, 100, 56000],
  ] as const)(
    '最近一個月工資含獎金 3,000 元時，二月產假補足到含獎金的工資：%s',
    async (_, dailyPayCents, from, monthlyProration, paidPercent, expected) => {
      expect(
        await pay('2027-02', [from, '2027-03-30'], {
          dailyPayCents,
          monthlyProration,
          paidPercent,
          withBonus: true,
        }),
      ).toBeCloseTo(expected, 2);
    },
  );

  it.each([
    ['2027-01-06', 51000],
    ['2027-01-03', 48000],
  ])(
    '二月公傷病假的補足看事故日 %s 以前領到的工資',
    async (eventOn, expected) => {
      expect(
        await pay('2027-02', ['2027-01-10', '2027-03-07'], {
          dailyPayCents: '170000',
          eventOn,
          leaveTypeId: 'injury',
          withBonus: true,
        }),
      ).toBe(expected);
    },
  );

  // 48,000 元自 3 月起調為 51,000 元，每天多 100 元
  const raises: [string, string][] = [['2027-03-01', '5100000']];
  it.each([
    ['調薪前一個月照原日薪', '2027-02', '160000', raises, 48000],
    ['調薪的月份起跟著調', '2027-03', '160000', raises, 52700],
    ['含獎金的日薪也加上調薪', '2027-04', '170000', raises, 54000],
    [
      '調低時不減少',
      '2027-03',
      '160000',
      [['2027-03-01', '4500000']] as [string, string][],
      49600,
    ],
    [
      '調高後再調低時維持調高的金額',
      '2027-04',
      '160000',
      [...raises, ['2027-04-01', '4900000']] as [string, string][],
      51000,
    ],
  ])(
    '公傷病假期間調薪：%s',
    async (_, month, dailyPayCents, raised, expected) => {
      expect(
        await pay(month, ['2027-01-10', '2027-05-20'], {
          dailyPayCents,
          leaveTypeId: 'injury',
          raises: raised,
        }),
      ).toBe(expected);
    },
  );

  it.each([
    ['4800000', 49600],
    ['5100000', 52700],
  ])(
    '事故後先調低、請假中調回 %s 分時，只加超過事故前工資的部分',
    async (cents, expected) => {
      expect(
        await pay('2027-03', ['2027-02-10', '2027-05-20'], {
          eventOn: '2027-01-10',
          leaveTypeId: 'injury',
          raises: [
            ['2027-02-01', '4500000'],
            ['2027-03-01', cents],
          ],
        }),
      ).toBe(expected);
    },
  );

  it('公傷病假期間由時薪加津貼改為月薪時，不低於新的月薪', async () => {
    expect(
      await pay('2027-04', ['2027-01-10', '2027-05-20'], {
        allowanceCents: '300000',
        leaveTypeId: 'injury',
        raisedSalaryType: 'monthly',
        raises: [['2027-04-01', '5100000']],
        salaryCents: '20000',
        salaryType: 'hourly',
      }),
    ).toBe(51000);
  });

  it.each([
    ['injury', 'monthly', '4500000'],
    ['injury', 'hourly', '15000'],
    ['maternity', 'monthly', '4500000'],
    ['maternity', 'hourly', '15000'],
  ] as const)(
    '還沒發過薪水、請假後二月改為較低的薪資時，補足到原本的月薪：%s %s',
    async (leaveTypeId, raisedSalaryType, cents) => {
      expect(
        await pay('2027-02', ['2027-01-22', '2027-05-20'], {
          eventOn: '2027-01-20',
          leaveTypeId,
          raisedSalaryType,
          raises: [['2027-02-01', cents]],
        }),
      ).toBe(48000);
    },
  );

  it('公傷病假期間二月調薪，補足到含獎金與調薪的工資', async () => {
    expect(
      await pay('2027-02', ['2027-01-10', '2027-05-20'], {
        dailyPayCents: '170000',
        leaveTypeId: 'injury',
        raises: [['2027-02-01', '5000000']],
        withBonus: true,
      }),
    ).toBe(53000);
  });

  it('公傷病假期間時薪調高，以請假前平日班的時數計算', async () => {
    await db.insert(schema.attendanceShift).values({
      id: 'shift',
      organizationId: 'org',
      employeeId: 'amy',
      dayKind: 'workday',
      startsAt: new Date('2027-01-08T09:00:00+08:00'),
      endsAt: new Date('2027-01-08T15:00:00+08:00'),
    });
    expect(
      await pay('2027-04', ['2027-01-10', '2027-05-20'], {
        dailyPayCents: '120000',
        leaveTypeId: 'injury',
        raises: [['2027-04-01', '22000']],
        salaryCents: '20000',
        salaryType: 'hourly',
      }),
    ).toBe(39600);
    await db.delete(schema.attendanceShift);
  });

  it('產假期間調薪不影響已定的日薪', async () => {
    expect(await pay('2027-03', ['2027-01-10', '2027-05-20'], { raises })).toBe(
      49600,
    );
  });

  it.each(['thirtyDays', 'calendarDays'] as const)(
    '二月只請部分日數時，底薪比例為 %s 也領足月薪',
    async (monthlyProration) => {
      expect(
        await pay('2027-02', ['2027-02-02', '2027-03-30'], {
          monthlyProration,
        }),
      ).toBe(48000);
    },
  );

  it.each(['thirtyDays', 'calendarDays'] as const)(
    '底薪比例為 %s 時，多請一天產假不會讓當月薪資變少，也不低於月薪',
    async (monthlyProration) => {
      for (const [month, next, days] of [
        ['2027-02', '2027-03', 28],
        ['2027-03', '2027-04', 31],
        ['2027-04', '2027-05', 30],
      ] as const) {
        const totals: number[] = [];
        for (const leaveDays of [1, days - 2, days - 1, days]) {
          const from = `${month}-${String(days - leaveDays + 1).padStart(2, '0')}`;
          totals.push(
            await pay(month, [from, `${next}-20`], { monthlyProration }),
          );
          await clear();
        }
        expect(totals[0]).toBeGreaterThanOrEqual(48000);
        expect(totals).toEqual([...totals].sort((a, b) => a - b));
        expect(totals.at(-1)).toBe(days === 31 ? 49600 : 48000);
      }
    },
  );

  it('二月的產假拆成多筆請假時不會多出進位', () => {
    const leave = (from: string, to: string) => ({
      startsAt: at(from),
      endsAt: at(to),
      leaveCaseId: 'case',
      paidPercent: 100,
    });
    const terms = {
      salaryCents: '4800000',
      salaryType: 'monthly',
      allowanceCents: '0',
    } as schema.PayrollTerms;
    expect(
      calendarLeavePay(
        [
          leave('2027-02-01', '2027-02-02'),
          leave('2027-02-02', '2027-02-03'),
          leave('2027-02-03', '2027-03-01'),
        ],
        [{ id: 'case', dailyPayCents: '160000' }],
        at('2027-02-01').getTime(),
        at('2027-03-01').getTime(),
        () => calendarLeaveDailyFloor(terms, 28, 0),
      ).payCents,
    ).toBe(4800000n);
  });

  it('資遣費的平均工資依二月的月薪剔除補足後的產假工資', async () => {
    await pay('2027-02', ['2027-01-10', '2027-02-15'], {
      monthlyProration: 'calendarDays',
      paidPercent: 50,
    });
    const GROSS: Record<string, string> = {
      '2027-01': '3160000',
      '2027-02': '4500000',
    };
    await db.insert(schema.payrollStatement).values(
      [
        '2026-10',
        '2026-11',
        '2026-12',
        '2027-01',
        '2027-02',
        '2027-03',
        '2027-04',
        '2027-05',
      ].map((month) => ({
        id: month,
        organizationId: 'org',
        employeeId: 'amy',
        employeeName: 'Amy',
        month,
        idempotencyKey: month,
        status: 'published' as const,
        paidOn: '2027-06-01',
        reason: 'x',
        createdBy: 'owner',
        snapshot: {
          grossCents: GROSS[month] ?? '4800000',
          lines: [],
        } as unknown as schema.PayrollSnapshot,
      })),
    );
    const [employee] = await db.select().from(schema.attendanceEmployee);
    const [{ terms }] = await db.select().from(schema.payrollTerms);
    expect(
      await db.transaction((tx) =>
        averageDailyWage(tx as never, {
          medicalSegments: [],
          employee,
          terminatedAt: at('2027-06-01'),
          currentMonth: '2027-06',
          currentWageCents: 0n,
          termsAt: (date) => ({
            ...terms,
            salaryCents: date < at('2027-02-01') ? '4800000' : '6000000',
          }),
          hourly: false,
        }),
      ),
    ).toEqual({
      // 扣掉產假 36 天，往前推到 10/26
      numerator: 29329044n * 1_000_000n,
      denominator: 182n * 1_000_000n,
    });
  });

  // https://www.mol.gov.tw/1607/28690/2282/2284/2290/7157/post
  it.each([
    // 6/22～6/30 共 9 天 18,000 元，加 7 月到 12/24 的 273,600 元，仍是 183 天
    [
      '3 日家庭照顧假',
      'familyCare',
      ['2027-09-07', '2027-09-10'],
      ['2027-09-07', '2027-09-08', '2027-09-09'],
      { '2027-06': '6000000', '2027-09': '4320000' },
      29_160_000n,
    ],
    // 推到留停前的 8/26～8/31 共 6 天 11,612.9 元；留停的月份沒有薪資單也能算
    [
      '育嬰留停',
      'parental',
      ['2026-09-01', '2027-07-01'],
      [],
      { '2026-08': '6000000', '2027-09': '4800000' },
      29_001_290n,
    ],
  ] as const)(
    '請過%s，平均工資的起算日往前推',
    async (_, kind, [startsAt, endsAt], dates, gross, numerator) => {
      const GROSS: Record<string, string> = {
        '2027-07': '4800000',
        '2027-08': '4800000',
        '2027-10': '4800000',
        '2027-11': '4800000',
        ...gross,
      };
      await db.insert(schema.payrollStatement).values(
        Object.entries(GROSS).map(([month, grossCents]) => ({
          id: month,
          organizationId: 'org',
          employeeId: 'amy',
          employeeName: 'Amy',
          month,
          idempotencyKey: month,
          status: 'published' as const,
          paidOn: '2027-12-05',
          reason: 'x',
          createdBy: 'owner',
          snapshot: {
            grossCents,
            lines: [],
          } as unknown as schema.PayrollSnapshot,
        })),
      );
      await db
        .insert(schema.attendanceLeaveType)
        .values({
          id: kind,
          organizationId: 'org',
          name: kind,
          statutoryKind: kind,
        })
        .onConflictDoNothing();
      await db.insert(schema.attendanceRequest).values({
        id: kind,
        organizationId: 'org',
        employeeId: 'amy',
        kind: 'leave',
        status: 'approved',
        leaveTypeId: kind,
        leaveMinutes: 1440,
        startsAt: at(startsAt),
        endsAt: at(endsAt),
        reason: 'x',
      });
      if (dates.length)
        await db.insert(schema.attendanceShift).values(
          dates.map((date) => ({
            id: date,
            organizationId: 'org',
            employeeId: 'amy',
            dayKind: 'workday' as const,
            startsAt: new Date(`${date}T09:00:00+08:00`),
            endsAt: new Date(`${date}T17:00:00+08:00`),
          })),
        );
      const [employee] = await db.select().from(schema.attendanceEmployee);
      const average = await db.transaction((tx) =>
        averageDailyWage(tx as never, {
          medicalSegments: [],
          employee,
          terminatedAt: at('2027-12-25'),
          currentMonth: '2027-12',
          currentWageCents: 3840000n,
          termsAt: () =>
            ({
              allowanceCents: '0',
              salaryCents: '4800000',
              salaryType: 'monthly',
            }) as schema.PayrollTerms,
          hourly: false,
        }),
      );
      await db.delete(schema.attendanceShift);

      expect(average).toEqual({
        numerator: numerator * 1_000_000n,
        denominator: 183n * 1_000_000n,
      });
    },
  );

  it('三十一日的月份仍以日薪乘以日數計算', async () => {
    expect(await pay('2027-01', ['2026-12-20', '2027-02-14'])).toBe(49600);
  });

  it('三十日的月份領月薪', async () => {
    expect(await pay('2027-04', ['2027-03-20', '2027-05-15'])).toBe(48000);
  });

  const WEEKEND = {
    leave: ['2027-03-12', '2027-03-16'],
    leaveMinutes: 960,
    shifts: [
      ['2027-03-12T09:00', '2027-03-12T17:00'],
      ['2027-03-15T09:00', '2027-03-15T17:00'],
    ],
  };
  const NIGHT = {
    leave: ['2027-03-10', '2027-03-11'],
    leaveMinutes: 480,
    shifts: [
      ['2027-03-09T22:00', '2027-03-10T06:00'],
      ['2027-03-10T22:00', '2027-03-11T06:00'],
    ],
  };

  it.each([
    // 33,600 元 ÷ 27 天：時薪的週末沒有給薪，和請假日一起排除
    ['時薪，跨週末有排班', 'hourly', WEEKEND, 3_520_000, 3_360_000 / 27],
    // 46,400 元 − 病假半薪 1,600 元，÷ 29 天：月薪的週末有薪水，不排除
    ['月薪，跨週末有排班', 'monthly', WEEKEND, 4_640_000, 4_480_000 / 29],
    // 沒有班就沒有扣薪，不能排除日數
    [
      '月薪，沒有排班',
      'monthly',
      { ...WEEKEND, shifts: [] },
      4_800_000,
      4_800_000 / 31,
    ],
    // 前一晚的 6 小時加當晚的 2 小時，合計一天
    ['時薪夜班，請一整天', 'hourly', NIGHT, 3_520_000, 3_440_000 / 30],
  ] as const)(
    '病假的平均工資：%s',
    async (
      _,
      salaryType,
      { leave, leaveMinutes, shifts: times },
      grossCents,
      expected,
    ) => {
      await db.insert(schema.payrollStatement).values({
        id: 'march',
        organizationId: 'org',
        employeeId: 'amy',
        employeeName: 'Amy',
        month: '2027-03',
        idempotencyKey: 'march',
        status: 'published',
        paidOn: '2027-04-05',
        reason: 'x',
        createdBy: 'owner',
        snapshot: {
          grossCents: String(grossCents),
          lines: [],
        } as unknown as schema.PayrollSnapshot,
      });
      await db
        .insert(schema.attendanceLeaveType)
        .values({
          id: 'sick',
          organizationId: 'org',
          name: '病假',
          statutoryKind: 'sick',
        })
        .onConflictDoNothing();
      await db.insert(schema.attendanceRequest).values({
        id: 'sick',
        organizationId: 'org',
        employeeId: 'amy',
        kind: 'leave',
        status: 'approved',
        leaveTypeId: 'sick',
        leaveMinutes,
        startsAt: at(leave[0]),
        endsAt: at(leave[1]),
        reason: 'x',
      });
      const shifts = times.map(([startsAt, endsAt]) => ({
        id: startsAt,
        organizationId: 'org',
        employeeId: 'amy',
        dayKind: 'workday' as const,
        startsAt: new Date(`${startsAt}:00+08:00`),
        endsAt: new Date(`${endsAt}:00+08:00`),
      }));
      if (shifts.length) await db.insert(schema.attendanceShift).values(shifts);
      const [employee] = await db.select().from(schema.attendanceEmployee);
      const average = await db.transaction((tx) =>
        averageDailyWage(tx as never, {
          medicalSegments: shifts.map(({ startsAt, endsAt }) => ({
            requestId: 'sick',
            kind: 'sick',
            start: Math.max(startsAt.getTime(), at(leave[0]).getTime()),
            end: Math.min(endsAt.getTime(), at(leave[1]).getTime()),
            units: 1,
            calendar: false,
            paidFraction: 0.5,
            year: 2027,
          })),
          employee: { ...employee, hiredAt: at('2027-03-01') },
          terminatedAt: at('2027-04-01'),
          currentMonth: '2027-04',
          currentWageCents: 0n,
          termsAt: () =>
            ({
              allowanceCents: '0',
              salaryCents: salaryType === 'hourly' ? '20000' : '4800000',
              salaryType,
            }) as schema.PayrollTerms,
          hourly: salaryType === 'hourly',
        }),
      );
      await db.delete(schema.attendanceShift);

      expect(Number(average!.numerator) / Number(average!.denominator)).toBe(
        expected,
      );
    },
  );
});
