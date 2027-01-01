import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';

import { PayrollRulesService } from './payroll-rules.service.js';
import { taiwan2026 } from './taiwan-rules.fixture.js';
import { employerCosts, taiwanDeductions } from './taiwan-rules.js';

const migration = readFileSync('./drizzle/0363_payroll_rules_2027.sql', 'utf8');
const insuranceMigration = readFileSync(
  './drizzle/0460_payroll_insurance_2027.sql',
  'utf8',
);

interface RuleSetRow {
  rules: typeof taiwan2026;
  sources: { label: string }[];
  unconfirmed: string[];
  rates_carried_from: string | null;
}

describe('2027 年薪資規則集', () => {
  let client: PGlite;

  const ruleSet = async (effectiveFrom: string) =>
    (
      await client.query<RuleSetRow>(
        `select rules, sources, unconfirmed, rates_carried_from from payroll_rule_set where effective_from = $1`,
        [effectiveFrom],
      )
    ).rows[0];

  beforeAll(async () => {
    client = createPGlite();
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });
  });
  afterAll(() => client.close());

  it('寫入 116 年公告的費率、級距與最低工資', async () => {
    const { rates_carried_from, rules, unconfirmed } = await ruleSet('2027-01');

    expect(rates_carried_from).toBe('2026-01');
    expect(unconfirmed).toEqual([]);
    expect(rules).toMatchObject({
      laborPercentBp: 1200,
      employmentPercentBp: 100,
      healthPercentBp: 517,
      minimumMonthlyWageCents: '3090000',
      minimumHourlyWageCents: '20500',
      employmentInsuredWageCap: 50600,
      healthAverageDependentsBp: 5600,
      confirmedYears: { employmentInsuredWageCap: 2027, healthRates: 2027 },
      withholdingTable: { ...taiwan2026.withholdingTable, year: 2027 },
    });
    // 公告只把第一級由 29,500 改為 30,900 並刪除 30,300；未達最低工資的級距保留 29,500
    const general = (grades: number[]) => [30900, ...grades.slice(2)];
    const withSubMinimum = (grades: number[]) =>
      grades.map((grade) => (grade === 30300 ? 30900 : grade));
    expect(rules.laborGrades).toEqual(general(taiwan2026.laborGrades));
    expect(rules.occupationalGrades).toEqual(
      general(taiwan2026.occupationalGrades),
    );
    expect(rules.healthGrades).toEqual(general(taiwan2026.healthGrades));
    expect(rules.partTimeLaborGrades).toEqual(
      withSubMinimum(taiwan2026.partTimeLaborGrades),
    );
    expect(rules.pensionGrades).toEqual(
      withSubMinimum(taiwan2026.pensionGrades),
    );
  });

  // https://www.nhi.gov.tw/ch/cp-20789-fd959-2576-1.html
  it.each([
    [30900, 479, 1495],
    [31800, 493, 1539],
    [45800, 710, 2216],
    [150000, 2327, 7259],
    [313000, 4855, 15146],
  ])(
    '投保金額 %i 元的健保費與健保署 116 年負擔金額表相同',
    async (healthBasis, employee, employer) => {
      const { rules } = await ruleSet('2027-01');
      const insurance = {
        laborCoverage: 'both' as const,
        laborBasis: 30900,
        occupationalBasis: 30900,
        healthBasis,
        healthDependents: 0,
        pensionBasis: 30900,
        voluntaryPercent: 0,
        employerPercent: 6,
        taxMethod: 'resident5' as const,
        withholdingDependents: 0,
      };

      expect(
        taiwanDeductions(rules, insurance, BigInt(healthBasis * 100))
          .healthInsuranceCents,
      ).toBe(String(employee * 100));
      expect(
        employerCosts(rules, insurance, {
          contributionDays: 30,
          healthCharged: true,
          occupationalAccidentRateMicros: 1300,
        }),
      ).toContainEqual({
        code: 'healthInsurance',
        amountCents: String(employer * 100),
      });
    },
  );

  it('來源改列正式公告，不再列草案與 115 年的健保分級表', async () => {
    const labels = (await ruleSet('2027-01')).sources.map(({ label }) => label);

    expect(labels).toEqual(
      expect.arrayContaining([
        expect.stringContaining('勞動保 1 字第 1150102990 號令'),
        '全民健康保險投保金額分級表（116.1.1 生效）',
      ]),
    );
    expect(labels.filter((label) => label.includes('草案'))).toEqual([]);
    expect(labels).not.toContain('全民健康保險投保金額分級表（115.1.1 生效）');
  });

  it('2027 年的年度項目都已確認，11 月起改提醒 2028 年', async () => {
    const service = new PayrollRulesService(
      drizzle(client, { schema }) as unknown as DrizzleDB,
    );
    const yearlyItems = async (now: string) =>
      (await service.dataIssues(new Date(now))).filter(
        ({ kind }) => kind === 'yearlyItemsOutdated',
      );

    expect(await yearlyItems('2027-01-02T00:00:00Z')).toEqual([]);
    expect(await yearlyItems('2027-11-02T00:00:00Z')).toEqual([
      {
        kind: 'yearlyItemsOutdated',
        year: '2028',
        items: ['withholdingTable', 'employmentInsuredWageCap', 'healthRates'],
      },
    ]);
    expect(
      (await service.list()).map(({ outdatedGrades }) => outdatedGrades),
    ).toEqual([[], []]);
  });

  it('不動 2026 年的規則集', async () => {
    const { rules } = await ruleSet('2026-01');

    expect(rules.laborPercentBp).toBe(1150);
    expect(rules.employmentInsuredWageCap).toBeUndefined();
    expect(rules.confirmedYears).toBeUndefined();
    expect(rules.healthGrades).toEqual(taiwan2026.healthGrades);
    expect(rules.withholdingTable.year).toBe(2026);
  });

  it('更正每日匯入已先建立、費率仍沿用前一期的 2027 年規則集', async () => {
    const healthGrades = [30900, 313000];
    await client.query(
      `update payroll_rule_set
       set rules = (select rules from payroll_rule_set where effective_from = '2026-01') || $1::jsonb,
           sources = (select sources from payroll_rule_set where effective_from = '2026-01'),
           unconfirmed = '["minimumHourlyWageCents"]'
       where effective_from = '2027-01'`,
      [JSON.stringify({ healthGrades })],
    );

    await client.exec(migration);

    const { rules, sources, unconfirmed } = await ruleSet('2027-01');
    expect(rules.laborPercentBp).toBe(1200);
    expect(rules.withholdingTable.year).toBe(2027);
    expect(rules.healthGrades).toEqual(healthGrades);
    expect(unconfirmed).toEqual([]);
    expect(
      sources.filter(({ label }) => label.startsWith('勞工保險普通事故')),
    ).toHaveLength(1);
  });

  it('確認 116 年健保時不蓋掉每日匯入已更新的級距', async () => {
    const healthGrades = [30900, 320000];
    await client.query(
      `update payroll_rule_set set rules = rules || $1::jsonb where effective_from = '2027-01'`,
      [JSON.stringify({ healthGrades })],
    );

    await client.exec(insuranceMigration);

    const { rules } = await ruleSet('2027-01');
    expect(rules.healthGrades).toEqual(healthGrades);
    expect(rules.confirmedYears).toEqual({
      employmentInsuredWageCap: 2027,
      healthRates: 2027,
    });
  });
});
