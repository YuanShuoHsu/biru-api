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

const insurance = {
  employerPercent: 6,
  healthDependents: 0,
  taxMethod: 'resident5' as const,
  voluntaryHealthInsurance: true,
  voluntaryPercent: 0,
  withholdingDependents: 0,
};

describe('投保級距的推導與試算檢查', () => {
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
         ('amy', 'org', 'amy', '2025-01-01T00:00:00+08:00', '1990-01-01');`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.payrollStatement);
    await db.delete(schema.payrollTerms);
  });

  afterAll(async () => {
    await client.close();
  });

  const publish = (wages: Record<string, number>) =>
    db.insert(schema.payrollStatement).values(
      Object.entries(wages).map(([month, wage]) => ({
        id: month,
        organizationId: 'org',
        employeeId: 'amy',
        employeeName: 'Amy',
        month,
        status: 'published' as const,
        snapshot: {
          grossCents: String(wage * 100),
          lines: [],
        } as unknown as (typeof schema.payrollStatement.$inferInsert)['snapshot'],
        reason: '',
        idempotencyKey: month,
        createdBy: 'owner',
        paidOn: `${month}-28`,
      })),
    );

  const save = async (
    effectiveMonth: string,
    salary: number,
    salaryType: 'hourly' | 'monthly' = 'monthly',
  ) => {
    const { terms } = await service.saveTerms(actor, {
      allowanceCents: '0',
      effectiveFrom: `${effectiveMonth}-01`,
      employeeId: 'amy',
      insurance,
      otherDeductionCents: '0',
      salaryCents: String(salary * 100),
      salaryType,
    });
    return terms.insurance;
  };

  const blockersOf = (month: string) =>
    db.transaction(async (tx) => {
      const snapshot = Reflect.get(service, 'snapshot') as (
        ...args: unknown[]
      ) => Promise<{ blockers: string[] }>;
      return (await snapshot.call(service, tx, actor, 'amy', month)).blockers;
    });

  it('加班費讓平均高於約定月薪時會阻擋，照提示重存該月的薪資條件後解除', async () => {
    await save('2026-01', 30000);
    await publish({ '2026-05': 34000, '2026-06': 33000, '2026-07': 35000 });
    expect(await blockersOf('2026-09')).toContain(
      'insuranceBasisUnderDeclared',
    );

    expect(await save('2026-09', 30000)).toMatchObject({
      healthBasis: 34800,
      occupationalBasis: 34800,
      pensionBasis: 34800,
    });
    expect(await blockersOf('2026-09')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
    expect(await blockersOf('2027-02')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('在兩次法定調整之間重存時，儲存與檢查都改用該生效月申報前三個月', async () => {
    await save('2026-01', 200, 'hourly');
    await publish({
      '2026-05': 40000,
      '2026-06': 40000,
      '2026-07': 40000,
      '2026-08': 31000,
      '2026-09': 31000,
      '2026-10': 31000,
    });
    expect(await blockersOf('2026-12')).toContain(
      'insuranceBasisUnderDeclared',
    );

    expect(await save('2026-12', 200, 'hourly')).toMatchObject({
      pensionBasis: 31800,
    });
    expect(await blockersOf('2026-12')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('下一次法定調整後改用 11 月至 1 月檢查', async () => {
    await save('2026-01', 30000);
    await publish({ '2026-11': 34000, '2026-12': 34000, '2027-01': 34000 });

    expect(await blockersOf('2027-02')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
    expect(await blockersOf('2027-03')).toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('月薪調高時不低於新的約定月薪', async () => {
    await publish({ '2026-05': 30000, '2026-06': 30000, '2026-07': 30000 });

    expect(await save('2026-09', 36000)).toMatchObject({ pensionBasis: 36300 });
  });

  it('月薪調高後，加班費平均加在調整後的約定月薪上', async () => {
    await save('2026-01', 30000);
    await publish({ '2026-06': 34000, '2026-07': 34000, '2026-08': 34000 });

    expect(await save('2026-10', 36000)).toMatchObject({ pensionBasis: 40100 });
    expect(await blockersOf('2026-10')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('月薪調降時以調整後的約定月薪申報，加班費仍取三個月平均', async () => {
    await save('2026-01', 40000);
    await publish({ '2026-06': 40000, '2026-07': 40000, '2026-08': 40000 });
    expect(await save('2026-10', 30000)).toMatchObject({ pensionBasis: 30300 });
    expect(await blockersOf('2026-10')).not.toContain(
      'insuranceBasisUnderDeclared',
    );

    await db.delete(schema.payrollStatement);
    await publish({ '2026-06': 44000, '2026-07': 43000, '2026-08': 45000 });
    expect(await blockersOf('2026-10')).toContain(
      'insuranceBasisUnderDeclared',
    );
    expect(await save('2026-10', 30000)).toMatchObject({ pensionBasis: 34800 });
    expect(await blockersOf('2026-10')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('滿 66 歲的員工，2027 年 1 月起要重存薪資條件並投保就保', async () => {
    await db.update(schema.attendanceEmployee).set({ birthDate: '1960-06-01' });
    try {
      expect(await save('2026-12', 30000)).toMatchObject({
        laborCoverage: 'none',
      });
      expect(await blockersOf('2026-12')).not.toContain(
        'employmentInsuranceRequired',
      );
      expect(await blockersOf('2027-01')).toContain(
        'employmentInsuranceRequired',
      );

      expect(await save('2027-01', 30900)).toMatchObject({
        laborCoverage: 'employment',
      });
      expect(await blockersOf('2027-01')).not.toContain(
        'employmentInsuranceRequired',
      );
    } finally {
      await db
        .update(schema.attendanceEmployee)
        .set({ birthDate: '1990-01-01' });
    }
  });

  it('時薪改為月薪時，不用時薪期間的平均', async () => {
    await save('2026-01', 200, 'hourly');
    await publish({ '2026-06': 45000, '2026-07': 45000, '2026-08': 45000 });

    expect(await save('2026-10', 32000)).toMatchObject({ pensionBasis: 33300 });
    expect(await blockersOf('2026-10')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('1 月生效時參考月份跨到前一年', async () => {
    await save('2026-01', 32000);
    await publish({ '2026-09': 36000, '2026-10': 36000, '2026-11': 36000 });

    expect(await save('2027-01', 32000)).toMatchObject({ pensionBasis: 36300 });
    expect(await blockersOf('2027-01')).not.toContain(
      'insuranceBasisUnderDeclared',
    );
  });

  it('三個月的薪資單沒有全部發布時用約定月薪', async () => {
    await publish({ '2026-06': 34000, '2026-07': 34000 });

    expect(await save('2026-09', 30000)).toMatchObject({ pensionBasis: 30300 });
  });
});
