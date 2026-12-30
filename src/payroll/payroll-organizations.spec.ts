import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { PayrollTermsDto } from './dto/payroll-terms.dto.js';
import { PayrollEarningsService } from './payroll-earnings.service.js';
import { PayrollRulesService } from './payroll-rules.service.js';
import { PayrollService } from './payroll.service.js';

const actorOf = (organizationId: string): AttendanceActor => ({
  organizationId,
  userId: `${organizationId}-owner`,
  role: 'owner',
});

const biru = actorOf('biru');
const cafe = actorOf('cafe');

const termsOf = (employeeId: string): PayrollTermsDto => ({
  allowanceCents: '0',
  effectiveFrom: '2026-01-01',
  employeeId,
  insurance: {
    employerPercent: 6,
    healthDependents: 0,
    taxMethod: 'resident5',
    voluntaryHealthInsurance: false,
    voluntaryPercent: 0,
    withholdingDependents: 0,
  },
  otherDeductionCents: '0',
  salaryCents: '4800000',
  salaryType: 'monthly',
});

describe('各門市的薪資互不相通（PGlite）', () => {
  let client: PGlite;
  let earnings: PayrollEarningsService;
  let service: PayrollService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const drizzleDB = db as unknown as DrizzleDB;
    earnings = new PayrollEarningsService(drizzleDB);
    service = new PayrollService(
      drizzleDB,
      new PayrollRulesService(drizzleDB),
      earnings,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const statement = (organizationId: string, status = 'published') =>
    client.query(
      `insert into payroll_statement (id, organization_id, employee_id, employee_name, month, status, snapshot, reason, idempotency_key, created_by, paid_on)
       values ($1, $2, $3, $3, '2026-01', $4, $5, 'initial', $1, $6, '2026-01-31')`,
      [
        `${organizationId}-statement`,
        organizationId,
        `${organizationId}-staff`,
        status,
        JSON.stringify({
          deductionCents: '0',
          grossCents: '5000000',
          lines: [{ amountCents: '5000000', code: 'base', kind: 'earning' }],
          netCents: '5000000',
          terms: {},
        }),
        `${organizationId}-owner`,
      ],
    );

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user" cascade;
      update payroll_rule_set set checked_at = now();
    `);
    for (const id of ['biru', 'cafe'])
      await client.exec(`
        insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
        values ('${id}', '${id}', '${id}', now(), 'TW', '桃園市', '大園區', '中正東路一段');
        insert into "user" (id, name, first_name, email) values
          ('${id}-owner', '${id} 店主', '店主', '${id}-owner@example.com'),
          ('${id}-staff', '${id} 員工', '員工', '${id}-staff@example.com');
        insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, payday, payday_next_month, occupational_experience_rate_micros, overtime_agreed_from, voluntary_labor_insurance_from)
        values ('${id}', 25, 121, 100, '{}', 5, true, 1200, '2026-01-01', '2026-01');
        insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date)
        values ('${id}-staff', '${id}', '${id}-staff', '2026-01-01T00:00:00+08:00', '1990-01-01');
        insert into payroll_earning_type (id, organization_id, name, category)
        values ('${id}-bonus', '${id}', '獎金', 'bonus');
      `);
  });

  it('薪資條件只看得到自己門市的，也不能替別家店的員工設定', async () => {
    await service.saveTerms(biru, termsOf('biru-staff'));

    await expect(service.terms(biru)).resolves.toHaveLength(1);
    await expect(service.terms(cafe)).resolves.toEqual([]);
    await expect(
      service.saveTerms(cafe, termsOf('biru-staff')),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('列出與匯出薪資單時不含別家店的', async () => {
    await statement('biru');

    await expect(service.list(biru, false, {})).resolves.toMatchObject({
      data: [{ id: 'biru-statement' }],
      total: 1,
    });
    await expect(service.list(cafe, false, {})).resolves.toMatchObject({
      data: [],
      total: 0,
    });
    await expect(service.exportStatements(cafe, {})).resolves.toEqual([]);
  });

  it('不能審核或發布別家店的薪資單', async () => {
    await statement('biru', 'draft');

    for (const status of ['reviewed', 'published'] as const)
      await expect(
        service.transition(cafe, 'biru-statement', status),
      ).rejects.toMatchObject({ status: 404 });

    const { rows } = await client.query(`select status from payroll_statement`);
    expect(rows).toEqual([{ status: 'draft' }]);
  });

  it('不能替別家店的員工試算薪資單，也不能用別家店的加給項目', async () => {
    await service.saveTerms(biru, termsOf('biru-staff'));
    const draft = (actor: AttendanceActor, earningTypeId?: string) =>
      service.draft(actor, {
        earnings: earningTypeId
          ? [{ amountCents: '100000', earningTypeId }]
          : [],
        employeeId: 'biru-staff',
        idempotencyKey: '7c1f5e0e-6f0f-4d43-9f0c-1f5a3f7b8a01',
        month: '2026-02',
        reason: '',
      });

    await expect(draft(cafe)).rejects.toMatchObject({ status: 404 });
    await expect(draft(biru, 'cafe-bonus')).rejects.toMatchObject({
      status: 400,
    });
    await expect(draft(biru, 'biru-bonus')).resolves.toMatchObject({
      organizationId: 'biru',
    });
    await expect(
      earnings.earnings(biru, 'biru-staff', '2026-02'),
    ).resolves.toHaveLength(1);
    await expect(
      earnings.earnings(cafe, 'biru-staff', '2026-02'),
    ).resolves.toEqual([]);
  });

  it('雇主補充保費只計入自己門市發出的薪資', async () => {
    await statement('biru');

    await expect(
      service.employerHealthSupplement(biru, '2026-01'),
    ).resolves.toMatchObject({
      salaryCents: '5000000',
      unpublishedEmployees: 0,
    });
    await expect(
      service.employerHealthSupplement(cafe, '2026-01'),
    ).resolves.toMatchObject({ salaryCents: '0', unpublishedEmployees: 1 });
  });

  it('加給項目只列出自己門市的，不能改名或刪除別家店的', async () => {
    await expect(earnings.earningTypes(cafe, {})).resolves.toMatchObject({
      data: [{ id: 'cafe-bonus' }],
      total: 1,
    });
    await expect(
      earnings.renameEarningType(cafe, 'biru-bonus', { name: '改名' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      earnings.deleteEarningTypes(cafe, ['cafe-bonus', 'biru-bonus']),
    ).rejects.toMatchObject({ status: 404 });
    await expect(earnings.earningTypes(cafe, {})).resolves.toMatchObject({
      total: 1,
    });
  });
});
