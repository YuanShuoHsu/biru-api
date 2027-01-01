import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { PayrollRulesService } from './payroll-rules.service.js';
import { PayrollService } from './payroll.service.js';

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
         ('maternity', 'org', 'maternity', '產假')
         on conflict do nothing;`,
    );
  }, 60_000);

  const clear = async () => {
    await db.delete(schema.attendanceRequest);
    await db.delete(schema.attendanceLeaveCase);
    await db.delete(schema.payrollTerms);
  };

  afterEach(clear);

  afterAll(async () => {
    await client.close();
  });

  const pay = async (
    month: string,
    [from, to]: [string, string],
    {
      monthlyProration,
      paidPercent = 100,
    }: {
      monthlyProration?: 'calendarDays' | 'thirtyDays';
      paidPercent?: number;
    } = {},
  ) => {
    await service.saveTerms(actor, {
      allowanceCents: '0',
      effectiveFrom: '2026-12-01',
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
      salaryCents: '4800000',
      salaryType: 'monthly',
    });
    const [{ id: leaveTypeId }] = await db
      .select({ id: schema.attendanceLeaveType.id })
      .from(schema.attendanceLeaveType);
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
      eventDate: at(from),
      grantedMinutes: 1440 * 98,
      dailyPayCents: '160000',
      createdBy: 'owner',
    });
    await db.insert(schema.attendanceRequest).values({
      ...leave,
      id: 'leave',
      kind: 'leave',
      status: 'approved',
      leaveCaseId: 'case',
    });
    const { lines } = await db.transaction(async (tx) => {
      const snapshot = Reflect.get(service, 'snapshot') as (
        ...args: unknown[]
      ) => Promise<{ lines: { code: string; amountCents: string }[] }>;
      return snapshot.call(service, tx, actor, 'amy', month);
    });
    const amount = (code: string) =>
      Number(lines.find((line) => line.code === code)?.amountCents ?? 0) / 100;
    return (
      amount('basePay') - amount('leaveDeduction') + amount('calendarLeavePay')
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

  it('三十一日的月份仍以日薪乘以日數計算', async () => {
    expect(await pay('2027-01', ['2026-12-20', '2027-02-14'])).toBe(49600);
  });

  it('三十日的月份領月薪', async () => {
    expect(await pay('2027-04', ['2027-03-20', '2027-05-15'])).toBe(48000);
  });
});
