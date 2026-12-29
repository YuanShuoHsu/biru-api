import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';

import { PayrollRulesService } from './payroll-rules.service.js';
import { taiwan2026 } from './taiwan-rules.fixture.js';

const migration = readFileSync('./drizzle/0363_payroll_rules_2027.sql', 'utf8');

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

  it('寫入 116 年公告的費率、級距與最低工資，健保沿用前一期', async () => {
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
      healthGrades: taiwan2026.healthGrades,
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
    expect(rules.partTimeLaborGrades).toEqual(
      withSubMinimum(taiwan2026.partTimeLaborGrades),
    );
    expect(rules.pensionGrades).toEqual(
      withSubMinimum(taiwan2026.pensionGrades),
    );
  });

  it('列表只標示 2027 年的健保級距沿用舊表', async () => {
    const service = new PayrollRulesService(
      drizzle(client, { schema }) as unknown as DrizzleDB,
    );

    expect(
      (await service.list()).map(({ effectiveFrom, outdatedGrades }) => ({
        effectiveFrom,
        outdatedGrades,
      })),
    ).toEqual([
      { effectiveFrom: '2027-01', outdatedGrades: ['healthGrades'] },
      { effectiveFrom: '2026-01', outdatedGrades: [] },
    ]);
  });

  it('不動 2026 年的規則集', async () => {
    const { rules } = await ruleSet('2026-01');

    expect(rules.laborPercentBp).toBe(1150);
    expect(rules.employmentInsuredWageCap).toBeUndefined();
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
});
