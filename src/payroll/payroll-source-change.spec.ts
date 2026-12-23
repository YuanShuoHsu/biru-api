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

describe('試算後資料變動（PGlite）', () => {
  let client: PGlite;
  let service: PayrollService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PayrollService(
      db as unknown as DrizzleDB,
      new PayrollRulesService(db as unknown as DrizzleDB),
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      update payroll_rule_set set checked_at = now();
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email) values
        ('owner', 'Owner', 'Owner', 'owner@example.com'),
        ('amy', 'Amy', 'Amy', 'amy@example.com');
      insert into statutory_holiday (date, name) values ('2026-02-28', '和平紀念日');
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, payday, payday_next_month, occupational_experience_rate_micros, overtime_agreed_from)
      values ('org', 25, 121, 100, '{}', 5, true, 1200, '2026-01-01');
      insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date)
      values ('amy', 'org', 'amy', '2026-01-01T00:00:00+08:00', '1990-01-01');
      insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent)
      values ('personal', 'org', '事假', 'personal', 0);
      insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at) values
        ('feb', 'org', 'amy', '2026-02-26T09:00:00+08:00', '2026-02-26T17:00:00+08:00'),
        ('mar-1', 'org', 'amy', '2026-03-01T09:00:00+08:00', '2026-03-01T17:00:00+08:00'),
        ('mar-3', 'org', 'amy', '2026-03-03T09:00:00+08:00', '2026-03-03T17:00:00+08:00');
    `);
    await clock('feb', 'clockIn', '2026-02-26T09:00:00+08:00');
    await clock('feb', 'clockOut', '2026-02-26T17:00:00+08:00');
    await service.saveTerms(actor, {
      allowanceCents: '0',
      effectiveFrom: '2026-01-01',
      employeeId: 'amy',
      insurance: {
        employerPercent: 6,
        healthDependents: 0,
        taxMethod: 'resident5',
        voluntaryHealthInsurance: false,
        voluntaryPercent: 0,
        withholdingDependents: 0,
      },
      otherDeductionCents: '0',
      salaryCents: '4000000',
      salaryType: 'monthly',
    });
  });

  const clock = (
    shiftId: string,
    action: 'clockIn' | 'clockOut',
    occurredAt: string,
  ) =>
    client.query(
      `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
       values ($1, 'org', 'amy', $2, $3, $4, 25, 121, 5, '127.0.0.1', $1)`,
      [`${shiftId}-${action}`, shiftId, action, occurredAt],
    );

  const draft = () =>
    service.draft(actor, {
      employeeId: 'amy',
      idempotencyKey: crypto.randomUUID(),
      month: '2026-02',
    });

  it('下個月一日打卡、改班或請假後，上個月的草稿仍可覆核並發布', async () => {
    const { id, snapshot } = await draft();
    expect(snapshot).toMatchObject({ blockers: [], violations: [] });

    await clock('mar-1', 'clockIn', '2026-03-01T09:00:00+08:00');
    await service.transition(actor, id, 'reviewed');

    await clock('mar-1', 'clockOut', '2026-03-01T17:00:00+08:00');
    await client.exec(`
      update attendance_shift set ends_at = '2026-03-03T18:00:00+08:00' where id = 'mar-3';
      insert into attendance_request (id, organization_id, employee_id, kind, starts_at, ends_at, reason, leave_type_id)
      values ('leave', 'org', 'amy', 'leave', '2026-03-01T09:00:00+08:00', '2026-03-01T17:00:00+08:00', '有事', 'personal');
    `);

    await expect(
      service.transition(actor, id, 'published'),
    ).resolves.toMatchObject({ status: 'published' });
  });

  it('當月打卡更正後，已覆核的薪資單要重新試算才能發布', async () => {
    const { id } = await draft();
    await service.transition(actor, id, 'reviewed');

    await client.exec(
      `update attendance_event set occurred_at = '2026-02-26T16:00:00+08:00' where id = 'feb-clockOut'`,
    );

    await expect(service.transition(actor, id, 'published')).rejects.toThrow(
      'payrollSourceChanged',
    );
  });

  it('下個月的排班讓兩班間隔不足時，已覆核的薪資單要重新試算', async () => {
    await client.exec(`
      update attendance_shift set starts_at = '2026-02-28T15:00:00+08:00', ends_at = '2026-02-28T23:00:00+08:00', day_kind = 'restDay' where id = 'feb';
      update attendance_shift set starts_at = '2026-03-01T12:00:00+08:00' where id = 'mar-1';
      delete from attendance_event;
    `);
    await clock('feb', 'clockIn', '2026-02-28T15:00:00+08:00');
    await clock('feb', 'clockOut', '2026-02-28T23:00:00+08:00');
    const { id } = await draft();
    await service.transition(actor, id, 'reviewed');

    await client.exec(
      `update attendance_shift set starts_at = '2026-03-01T06:00:00+08:00' where id = 'mar-1'`,
    );

    await expect(service.transition(actor, id, 'published')).rejects.toThrow(
      'payrollSourceChanged',
    );
  });
});
