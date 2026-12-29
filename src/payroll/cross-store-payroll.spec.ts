import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import { AttendanceShiftsService } from '../attendance/attendance-shifts.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { PayrollEarningsService } from './payroll-earnings.service.js';
import { PayrollRulesService } from './payroll-rules.service.js';
import { PayrollService } from './payroll.service.js';

const actorOf = (organizationId: string): AttendanceActor => ({
  organizationId,
  userId: 'owner',
  role: 'owner',
});

const at = (date: string, time: string) => `${date}T${time}:00+08:00`;

describe('同雇主兩間門市的加班費合併計算（PGlite）', () => {
  let client: PGlite;
  let service: PayrollService;
  let shifts: AttendanceShiftsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const drizzleDB = db as unknown as DrizzleDB;
    service = new PayrollService(
      drizzleDB,
      new PayrollRulesService(drizzleDB),
      new PayrollEarningsService(drizzleDB),
    );
    shifts = new AttendanceShiftsService(drizzleDB, new EventEmitter2());
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      update payroll_rule_set set checked_at = now();
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      select id, id, id, now(), 'TW', '桃園市', '大園區', '中正東路一段' from unnest(array['a', 'b']) id;
      insert into organization_operating_type (organization_id, operating_type) values ('a', 'direct'), ('b', 'direct');
      insert into "user" (id, name, first_name, email) values
        ('owner', 'Owner', 'Owner', 'owner@example.com'),
        ('amy', 'Amy', 'Amy', 'amy@example.com');
      insert into statutory_holiday (date, name) values ('2026-03-10', '測試假日');
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, payday, payday_next_month, occupational_experience_rate_micros, overtime_agreed_from, voluntary_labor_insurance_from)
      select id, 25, 121, 100, '{}', 5, true, 1200, '2026-01-01', '2026-01' from organization;
      insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date)
      select 'amy-' || id, id, 'amy', '2026-01-01T00:00:00+08:00', '1990-01-01' from organization;
      insert into attendance_store_travel (organization_id, other_organization_id, minutes) values ('a', 'b', 30);
    `);
    for (const id of ['a', 'b'])
      await service.saveTerms(actorOf(id), {
        allowanceCents: '0',
        effectiveFrom: '2026-01-01',
        employeeId: `amy-${id}`,
        insurance: {
          employerPercent: 6,
          healthDependents: 0,
          taxMethod: 'resident5',
          voluntaryHealthInsurance: false,
          voluntaryPercent: 0,
          withholdingDependents: 0,
        },
        otherDeductionCents: '0',
        salaryCents: id === 'a' ? '4800000' : '30000',
        salaryType: id === 'a' ? 'monthly' : 'hourly',
      });
  });

  const work = async (
    organizationId: string,
    date: string,
    [startsAt, endsAt]: [string, string],
    { dayKind = 'workday', punched = true } = {},
  ) => {
    const shiftId = `${organizationId}-${date}-${startsAt}`;
    await client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
       values ($1, $2, 'amy-' || $2, $3, $4, $5)`,
      [shiftId, organizationId, at(date, startsAt), at(date, endsAt), dayKind],
    );
    if (!punched) return;
    for (const [action, time] of [
      ['clockIn', startsAt],
      ['clockOut', endsAt],
    ])
      await client.query(
        `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
         values ($1, $2, 'amy-' || $2, $3, $4, $5, 25, 121, 5, '127.0.0.1', $1)`,
        [
          `${shiftId}-${action}`,
          organizationId,
          shiftId,
          action,
          at(date, time),
        ],
      );
  };

  const draft = (organizationId: string) =>
    service.draft(actorOf(organizationId), {
      employeeId: `amy-${organizationId}`,
      idempotencyKey: crypto.randomUUID(),
      month: '2026-03',
    });

  // b 店只上幾小時，付不出勞健保自付額而出現的 negativeNetPay 與工時無關
  const blockersOf = ({ snapshot }: Awaited<ReturnType<typeof draft>>) =>
    snapshot.blockers.filter((blocker) => blocker !== 'negativeNetPay').sort();

  const lineOf = (
    { snapshot }: Awaited<ReturnType<typeof draft>>,
    code: string,
  ) => {
    const line = snapshot.lines.find((item) => item.code === code);
    return [line?.seconds, Number(line?.amountCents)];
  };

  it('後上班的門市接著算加班，交通時間也計入，先上班的門市不變', async () => {
    await work('a', '2026-03-02', ['08:00', '16:00']);
    await work('b', '2026-03-02', ['17:00', '19:00']);

    const [a, b] = [await draft('a'), await draft('b')];

    expect(lineOf(a, 'overtimePay')).toEqual([0, 0]);
    expect(blockersOf(b)).toEqual([]);
    expect(b.snapshot.violations).toEqual([]);
    expect(lineOf(b, 'basePay')).toEqual([0, 0]);
    // 交通 0.5 + 工作 2 小時：前 2 小時 ×4/3、後 0.5 小時 ×5/3，時薪 300 元
    expect(lineOf(b, 'overtimePay')).toEqual([2.5 * 3600, 105_000]);
  });

  it('沒超過 8 小時時，交通時間算正常工時', async () => {
    await work('a', '2026-03-02', ['08:00', '11:00']);
    await work('b', '2026-03-02', ['12:00', '14:00']);

    expect(lineOf(await draft('b'), 'basePay')).toEqual([2.5 * 3600, 75_000]);
  });

  it('同一天在兩間店來回時，加班時數只算一次', async () => {
    await work('a', '2026-03-02', ['06:00', '10:00']);
    await work('b', '2026-03-02', ['10:30', '13:30']);
    await work('a', '2026-03-02', ['14:00', '16:00']);

    const seconds = [await draft('a'), await draft('b')].map(
      (statement) => lineOf(statement, 'overtimePay')[0] ?? 0,
    );

    // 4 + 3 + 2 + 兩趟交通 1 小時 = 10 小時
    expect(seconds[0] + seconds[1]).toBe(2 * 3600);
  });

  it('國定假日在兩間店上班，加倍的 8 小時合計只有一份', async () => {
    await client.exec('update attendance_store_travel set minutes = 0');
    await work('a', '2026-03-10', ['08:00', '12:00'], { dayKind: 'holiday' });
    await work('b', '2026-03-10', ['13:00', '17:00'], { dayKind: 'holiday' });

    expect(lineOf(await draft('a'), 'holidayPay')[0]).toBe(4 * 3600);
    expect(lineOf(await draft('b'), 'holidayPay')[0]).toBe(4 * 3600);
  });

  it('他店當天還沒打卡完成或沒設定交通時間時，不能發布', async () => {
    await work('a', '2026-03-02', ['08:00', '16:00'], { punched: false });
    await work('b', '2026-03-02', ['17:00', '19:00']);
    await client.exec('delete from attendance_store_travel');

    expect(blockersOf(await draft('b'))).toEqual([
      'otherStoreAttendancePending',
      'storeTravelTimeRequired',
    ]);
  });

  it('他店休息日排了班沒去上，不擋發布也不計工時', async () => {
    await work('a', '2026-03-07', ['08:00', '12:00'], {
      dayKind: 'restDay',
      punched: false,
    });
    await work('b', '2026-03-07', ['13:00', '15:00'], { dayKind: 'restDay' });

    const statement = await draft('b');

    expect(blockersOf(statement)).toEqual([]);
    expect(lineOf(statement, 'overtimePay')[0]).toBe(2 * 3600);
  });

  it('單店沒超過、兩店合計超過 46 小時時列為違規', async () => {
    for (const day of ['02', '03', '04', '05', '06'])
      for (const week of [0, 7, 14]) {
        const date = `2026-03-${String(Number(day) + week).padStart(2, '0')}`;
        if (date === '2026-03-10') continue;
        await work('a', date, ['08:00', '16:00']);
        await work('b', date, ['16:30', '19:30']);
      }

    expect((await draft('b')).snapshot.violations).toEqual([
      'monthlyOvertimeExceeded',
    ]);
    expect((await draft('a')).snapshot.violations).toEqual([
      'monthlyOvertimeExceeded',
    ]);
    // 每天正常工時 8 小時、每週 40 小時，其餘是加班，不算每週超排
    expect((await draft('a')).snapshot.blockers).toEqual([]);
  });

  it('一間店發布後，另一間店不能再改當天的班', async () => {
    await work('a', '2026-03-02', ['08:00', '12:00'], { punched: false });
    await work('a', '2026-03-03', ['08:00', '12:00'], { punched: false });
    await work('b', '2026-03-02', ['13:00', '15:00']);
    await client.exec(`
      insert into payroll_statement (id, organization_id, employee_id, employee_name, month, idempotency_key, status, snapshot, reason, created_by, paid_on, published_at)
      values ('published', 'b', 'amy-b', 'Amy', '2026-03', 'key', 'published', '{}', '', 'owner', '2026-04-05', now())`);

    await expect(
      shifts.cancelShift(actorOf('a'), 'a-2026-03-02-08:00', {
        reason: '測試',
      }),
    ).rejects.toMatchObject({ response: { code: 'otherStorePayrollLocked' } });
    await shifts.cancelShift(actorOf('a'), 'a-2026-03-03-08:00', {
      reason: '測試',
    });
  });
});
