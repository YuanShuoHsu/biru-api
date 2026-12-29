import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, desc, eq, gt, like, lt, lte, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import type { Transaction } from '../attendance/attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from '../attendance/attendance-errors.js';
import {
  DAY_MS,
  platformDateString,
  platformMonthStart,
} from '../common/constants/timezone.js';
import { statutoryHoliday } from '../db/schema/attendance.js';
import {
  type OccupationalIndustryRate,
  payrollRuleSet,
  type PayrollRuleSource,
  type TaiwanRuleSet,
} from '../db/schema/payroll.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { ConfirmRuleSetDto } from './dto/confirm-rule-set.dto.js';
import {
  DATA_GOV_DATASET_API,
  describedPeriod,
  HEALTH_GRADE_DATASET,
  HOLIDAY_CALENDAR_DATASET,
  holidayCalendarYear,
  LABOR_CATEGORIES,
  LABOR_GRADE_DATASET,
  LABOR_RATE_DATASET,
  MINIMUM_WAGE_DATASET,
  OCCUPATIONAL_GRADE_DATASET,
  OCCUPATIONAL_RATE_DATASET,
  OUTDATABLE_GRADES,
  PENSION_GRADE_DATASET,
  parseDataGovResources,
  parseHealthGrades,
  parseHolidayCalendar,
  parseLaborGrades,
  parseLaborRates,
  parseMinimumWages,
  parseOccupationalGrades,
  parseOccupationalRates,
  parsePensionGrades,
  type YearlyPayrollItem,
} from './rule-source.js';

const JURISDICTION = 'TW';

interface GradeFeed {
  grades: Map<string, number[]>;
  sources: Map<string, PayrollRuleSource>;
}

interface MinimumWageFeed {
  wages: ReturnType<typeof parseMinimumWages>;
  source?: PayrollRuleSource;
}

type LaborRates = Pick<TaiwanRuleSet, 'laborPercentBp' | 'employmentPercentBp'>;

interface LaborRateFeed {
  rates: Map<string, LaborRates>;
  source?: PayrollRuleSource;
}

interface OccupationalRateFeed {
  tables: Map<
    string,
    {
      industries: OccupationalIndustryRate[];
      commutingAccidentRateMicros: number;
      source: PayrollRuleSource;
    }
  >;
}

const latestBy = <T extends { effectiveFrom: string }>(
  items: T[],
  effectiveFrom: string,
) => items.filter((item) => item.effectiveFrom <= effectiveFrom).at(-1);

const emptyFeed = (): GradeFeed => ({
  grades: new Map(),
  sources: new Map(),
});

const plausibleLadder = (next: number[], base: number[]) => {
  const floor = base[0];
  const ceiling = base[base.length - 1];

  return (
    next.length > 0 &&
    next[0] >= floor &&
    next[0] <= floor * 2 &&
    next[next.length - 1] >= ceiling &&
    next[next.length - 1] <= ceiling * 2
  );
};

const plausibleRates = (next: LaborRates, base: LaborRates) =>
  (['laborPercentBp', 'employmentPercentBp'] as const).every(
    (key) => next[key] >= base[key] / 2 && next[key] <= base[key] * 2,
  );

const plausibleWage = (nextCents: string, baseCents: string) =>
  BigInt(nextCents) >= BigInt(baseCents) &&
  BigInt(nextCents) <= BigInt(baseCents) * 2n;

const isWageUnconfirmed = ({
  unconfirmed,
}: Pick<typeof payrollRuleSet.$inferSelect, 'unconfirmed'>) =>
  unconfirmed.includes('minimumHourlyWageCents');

const staleRuleSet = (
  checkedAt: Date | null,
  latest: boolean,
  month: string,
) => {
  const [year, monthNumber] = month.split('-').map(Number);

  return (
    latest &&
    (!checkedAt || checkedAt < platformMonthStart(year, monthNumber - 1))
  );
};

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=L0060001&flno=19
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0050031&flno=17
const outdatedGrades = (rules: TaiwanRuleSet) =>
  OUTDATABLE_GRADES.filter(
    (key) =>
      BigInt(rules[key][0] * 100) < BigInt(rules.minimumMonthlyWageCents),
  );

const UNCHECKED_ALERT_MS = 3 * DAY_MS;

const NEXT_YEAR_ALERT_MONTH = 11;

const requiredYears = (now: Date) => {
  const [year, month] = platformDateString(now).split('-').map(Number);

  return month >= NEXT_YEAR_ALERT_MONTH ? [year, year + 1] : [year];
};

export type PayrollDataIssue =
  | { kind: 'rulesUnchecked' }
  | { kind: 'minimumWageUnconfirmed'; periods: string[] }
  | { kind: 'holidaysMissing'; years: string[] }
  | { kind: 'yearlyItemsOutdated'; year: string; items: YearlyPayrollItem[] };

const outdatedYearlyItems = (
  rules: TaiwanRuleSet,
  year: number,
): YearlyPayrollItem[] => {
  const confirmed = (confirmedYear = 0) => confirmedYear >= year;

  return [
    ...(confirmed(rules.withholdingTable.year)
      ? []
      : (['withholdingTable'] as const)),
    ...(['employmentInsuredWageCap', 'healthRates'] as const).filter(
      (item) => !confirmed(rules.confirmedYears?.[item]),
    ),
    ...(outdatedGrades(rules).includes('healthGrades')
      ? (['healthGrades'] as const)
      : []),
  ];
};

const platformMonth = () => platformDateString(new Date()).slice(0, 7);

export async function currentOccupationalIndustryRates(
  tx: DrizzleDB | Transaction,
) {
  const [row] = await tx
    .select({ rules: payrollRuleSet.rules })
    .from(payrollRuleSet)
    .where(
      and(
        eq(payrollRuleSet.jurisdiction, JURISDICTION),
        lte(payrollRuleSet.effectiveFrom, platformMonth()),
      ),
    )
    .orderBy(desc(payrollRuleSet.effectiveFrom))
    .limit(1);

  return row?.rules.occupationalIndustryRates ?? [];
}

@Injectable()
export class PayrollRulesService {
  private readonly logger = new Logger(PayrollRulesService.name);

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async resolve(tx: DrizzleDB | Transaction, month: string) {
    const [row] = await tx
      .select()
      .from(payrollRuleSet)
      .where(
        and(
          eq(payrollRuleSet.jurisdiction, JURISDICTION),
          lte(payrollRuleSet.effectiveFrom, month),
        ),
      )
      .orderBy(desc(payrollRuleSet.effectiveFrom))
      .limit(1);
    if (!row) return null;

    return {
      ...row,
      stale: staleRuleSet(
        row.checkedAt,
        !(await this.hasSuccessor(tx, row.effectiveFrom)),
        month,
      ),
    };
  }

  private async hasSuccessor(
    tx: DrizzleDB | Transaction,
    effectiveFrom: string,
  ) {
    const [successor] = await tx
      .select({ id: payrollRuleSet.id })
      .from(payrollRuleSet)
      .where(
        and(
          eq(payrollRuleSet.jurisdiction, JURISDICTION),
          gt(payrollRuleSet.effectiveFrom, effectiveFrom),
        ),
      )
      .limit(1);

    return !!successor;
  }

  async confirm(effectiveFrom: string, dto: ConfirmRuleSetDto) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(payrollRuleSet)
        .where(
          and(
            eq(payrollRuleSet.jurisdiction, JURISDICTION),
            eq(payrollRuleSet.effectiveFrom, effectiveFrom),
          ),
        )
        .for('update');
      if (!row) throw notFoundError();
      const confirmation = isWageUnconfirmed(row)
        ? undefined
        : row.sources.find(({ confirms }) => confirms);
      if (!isWageUnconfirmed(row) && !confirmation)
        throw conflictError('invalidPayrollState');
      const [previous] = await tx
        .select({ rules: payrollRuleSet.rules })
        .from(payrollRuleSet)
        .where(
          and(
            eq(payrollRuleSet.jurisdiction, JURISDICTION),
            lt(payrollRuleSet.effectiveFrom, effectiveFrom),
          ),
        )
        .orderBy(desc(payrollRuleSet.effectiveFrom))
        .limit(1);
      if (
        previous &&
        !plausibleWage(
          dto.minimumHourlyWageCents,
          previous.rules.minimumHourlyWageCents,
        )
      )
        throw badRequestError('implausibleMinimumWage');
      const inheriting = confirmation
        ? await this.inheritingPeriods(tx, effectiveFrom, confirmation)
        : [];
      const withConfirmation = ({
        rules,
        sources,
        unconfirmed,
      }: Pick<typeof row, 'rules' | 'sources' | 'unconfirmed'>) => ({
        rules: { ...rules, minimumHourlyWageCents: dto.minimumHourlyWageCents },
        unconfirmed: unconfirmed.filter(
          (field) => field !== 'minimumHourlyWageCents',
        ),
        sources: [
          ...sources.filter(
            (source) => !source.confirms && source.label !== dto.sourceLabel,
          ),
          {
            label: dto.sourceLabel,
            url: dto.sourceUrl,
            confirms: 'minimumHourlyWageCents' as const,
          },
        ],
      });
      const [updated] = await tx
        .update(payrollRuleSet)
        .set(withConfirmation(row))
        .where(eq(payrollRuleSet.id, row.id))
        .returning();
      for (const period of inheriting)
        await tx
          .update(payrollRuleSet)
          .set(withConfirmation(period))
          .where(eq(payrollRuleSet.id, period.id));

      return {
        ...updated,
        outdatedGrades: outdatedGrades(updated.rules),
        stale: staleRuleSet(
          updated.checkedAt,
          !(await this.hasSuccessor(tx, effectiveFrom)),
          platformMonth(),
        ),
      };
    });
  }

  private async inheritingPeriods(
    tx: Transaction,
    effectiveFrom: string,
    { label, url }: PayrollRuleSource,
  ) {
    const later = await tx
      .select()
      .from(payrollRuleSet)
      .where(
        and(
          eq(payrollRuleSet.jurisdiction, JURISDICTION),
          gt(payrollRuleSet.effectiveFrom, effectiveFrom),
        ),
      )
      .orderBy(asc(payrollRuleSet.effectiveFrom))
      .for('update');
    const end = later.findIndex(
      (row) =>
        isWageUnconfirmed(row) ||
        !row.sources.some(
          (source) =>
            source.confirms && source.label === label && source.url === url,
        ),
    );

    return end < 0 ? later : later.slice(0, end);
  }

  async list() {
    const rows = await this.db
      .select()
      .from(payrollRuleSet)
      .where(eq(payrollRuleSet.jurisdiction, JURISDICTION))
      .orderBy(desc(payrollRuleSet.effectiveFrom));
    const month = platformMonth();

    return rows.map((row, index) => ({
      ...row,
      outdatedGrades: outdatedGrades(row.rules),
      stale: staleRuleSet(row.checkedAt, index === 0, month),
    }));
  }

  async ingest() {
    const [earliest] = await this.db
      .select({ effectiveFrom: payrollRuleSet.effectiveFrom })
      .from(payrollRuleSet)
      .where(eq(payrollRuleSet.jurisdiction, JURISDICTION))
      .orderBy(asc(payrollRuleSet.effectiveFrom))
      .limit(1);
    const [
      labor,
      occupational,
      pension,
      health,
      minimumWage,
      occupationalRate,
      laborRate,
    ] = await Promise.all([
      this.laborFeed(),
      this.occupationalFeed(),
      this.pensionFeed(),
      this.healthFeed(earliest?.effectiveFrom),
      this.minimumWageFeed(),
      this.occupationalRateFeed(),
      this.laborRateFeed(),
    ]);

    return this.db.transaction(async (tx) => {
      const result = await this.write(
        tx,
        labor.general,
        labor.partTime,
        occupational,
        pension,
        health,
        minimumWage,
        occupationalRate,
        laborRate,
      );
      const missing = [
        [LABOR_GRADE_DATASET, labor.general.grades.size],
        [LABOR_RATE_DATASET, laborRate.rates.size],
        [OCCUPATIONAL_GRADE_DATASET, occupational.grades.size],
        [PENSION_GRADE_DATASET, pension.grades.size],
        [HEALTH_GRADE_DATASET, health.grades.size],
        [MINIMUM_WAGE_DATASET, minimumWage.wages.length],
        [OCCUPATIONAL_RATE_DATASET, occupationalRate.tables.size],
      ].flatMap(([dataset, count]) => (count ? [] : [dataset]));
      const checked = !missing.length && !result.rejected.length;
      if (missing.length)
        this.logger.warn(
          `官方資料集未能完整取得（${missing.join(', ')}），規則集未標記為已確認`,
        );
      else if (!checked)
        this.logger.warn('官方分級表或費率有期間被退回，規則集未標記為已確認');
      else if (result.latestId)
        await tx
          .update(payrollRuleSet)
          .set({ checkedAt: new Date() })
          .where(eq(payrollRuleSet.id, result.latestId));

      return {
        written: result.written,
        skipped: result.skipped,
        rejected: result.rejected,
        checked,
      };
    });
  }

  private async write(
    tx: Transaction,
    labor: GradeFeed,
    partTimeLabor: GradeFeed,
    occupational: GradeFeed,
    pension: GradeFeed,
    health: GradeFeed,
    minimumWage: MinimumWageFeed,
    occupationalRate: OccupationalRateFeed,
    laborRate: LaborRateFeed,
  ) {
    const existing = await tx
      .select()
      .from(payrollRuleSet)
      .where(eq(payrollRuleSet.jurisdiction, JURISDICTION))
      .orderBy(asc(payrollRuleSet.effectiveFrom));
    const known = [...existing];
    const written: string[] = [];
    const skipped: string[] = [];
    const rejected = new Set<string>();
    const periods = [
      ...new Set([
        ...labor.grades.keys(),
        ...partTimeLabor.grades.keys(),
        ...occupational.grades.keys(),
        ...pension.grades.keys(),
        ...health.grades.keys(),
        ...existing.map((row) => row.effectiveFrom),
        ...[
          ...minimumWage.wages.map((wage) => wage.effectiveFrom),
          ...occupationalRate.tables.keys(),
          ...laborRate.rates.keys(),
        ].filter(
          (effectiveFrom) =>
            !!existing[0] && effectiveFrom >= existing[0].effectiveFrom,
        ),
      ]),
    ].sort();
    const occupationalTables = [...occupationalRate.tables]
      .map(([effectiveFrom, table]) => ({ effectiveFrom, ...table }))
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

    for (const effectiveFrom of periods) {
      const base = [...known]
        .reverse()
        .find((row) => row.effectiveFrom <= effectiveFrom);
      if (!base) {
        skipped.push(effectiveFrom);
        continue;
      }
      const refreshed = (ladders: [number[] | undefined, number[]][]) => {
        const offered = ladders.filter(([next]) => next);
        if (!offered.length) return null;
        if (
          offered.some(([next, current]) => !plausibleLadder(next!, current))
        ) {
          rejected.add(effectiveFrom);

          return null;
        }

        return ladders.map(([next, current]) => next ?? current);
      };
      const laborLadders = refreshed([
        [labor.grades.get(effectiveFrom), base.rules.laborGrades],
        [
          partTimeLabor.grades.get(effectiveFrom),
          base.rules.partTimeLaborGrades,
        ],
      ]);
      const occupationalLadders = refreshed([
        [occupational.grades.get(effectiveFrom), base.rules.occupationalGrades],
      ]);
      const pensionLadders = refreshed([
        [pension.grades.get(effectiveFrom), base.rules.pensionGrades],
      ]);
      const healthLadders = refreshed([
        [health.grades.get(effectiveFrom), base.rules.healthGrades],
      ]);
      const [laborGrades, partTimeLaborGrades] = laborLadders ?? [
        base.rules.laborGrades,
        base.rules.partTimeLaborGrades,
      ];
      const [occupationalGrades] = occupationalLadders ?? [
        base.rules.occupationalGrades,
      ];
      const [pensionGrades] = pensionLadders ?? [base.rules.pensionGrades];
      const [healthGrades] = healthLadders ?? [base.rules.healthGrades];
      const offeredRates = laborRate.rates.get(effectiveFrom);
      const laborRates =
        offeredRates && plausibleRates(offeredRates, base.rules)
          ? offeredRates
          : undefined;
      if (offeredRates && !laborRates) rejected.add(effectiveFrom);
      const laborFloorCents = String(laborGrades[0] * 100);
      const latestWage = latestBy(minimumWage.wages, effectiveFrom);
      // 勞保級距第一級即最低月薪；級距已調高而最低工資資料未跟上時，那筆是前一期的值
      const wage =
        latestWage &&
        BigInt(latestWage.minimumMonthlyWageCents) >= BigInt(laborFloorCents)
          ? latestWage
          : undefined;
      const occupationalTable = latestBy(occupationalTables, effectiveFrom);
      const minimumMonthlyWageCents =
        wage?.minimumMonthlyWageCents ?? laborFloorCents;
      const minimumWageMoved =
        !wage && minimumMonthlyWageCents !== base.rules.minimumMonthlyWageCents;
      const rules: TaiwanRuleSet = {
        ...base.rules,
        ...laborRates,
        minimumMonthlyWageCents,
        ...(wage && { minimumHourlyWageCents: wage.minimumHourlyWageCents }),
        ...(occupationalTable && {
          occupationalIndustryRates: occupationalTable.industries,
          commutingAccidentRateMicros:
            occupationalTable.commutingAccidentRateMicros,
        }),
        laborGrades,
        partTimeLaborGrades,
        occupationalGrades,
        pensionGrades,
        healthGrades,
      };
      const carried =
        base.effectiveFrom === effectiveFrom
          ? base.ratesCarriedFrom
          : base.effectiveFrom;
      const fetched = [
        laborLadders &&
          (labor.sources.get(effectiveFrom) ??
            partTimeLabor.sources.get(effectiveFrom)),
        occupationalLadders && occupational.sources.get(effectiveFrom),
        pensionLadders && pension.sources.get(effectiveFrom),
        healthLadders && health.sources.get(effectiveFrom),
        wage && minimumWage.source,
        occupationalTable?.source,
        laborRates && laborRate.source,
      ].filter((source): source is PayrollRuleSource => !!source);
      const current = known.find((row) => row.effectiveFrom === effectiveFrom);
      const unconfirmed = [
        ...new Set([
          ...(current ?? base).unconfirmed.filter(
            (field) => !wage || field !== 'minimumHourlyWageCents',
          ),
          ...(minimumWageMoved ? (['minimumHourlyWageCents'] as const) : []),
        ]),
      ];
      const sources = [
        ...fetched,
        ...(current?.sources ?? base.sources).filter(
          (source) =>
            !(wage && source.confirms) &&
            !fetched.some((item) => item.label === source.label),
        ),
      ];
      if (
        current &&
        JSON.stringify(current.rules) === JSON.stringify(rules) &&
        JSON.stringify(current.unconfirmed) === JSON.stringify(unconfirmed) &&
        current.ratesCarriedFrom === carried &&
        !(wage && current.sources.some(({ confirms }) => confirms))
      )
        continue;
      const row = {
        id: current?.id ?? randomUUID(),
        jurisdiction: JURISDICTION,
        effectiveFrom,
        ruleVersion: `${JURISDICTION}-${effectiveFrom}`,
        rules,
        origin: 'official-api',
        sources,
        ratesCarriedFrom: carried,
        unconfirmed,
        fetchedAt: new Date(),
      };
      await tx
        .insert(payrollRuleSet)
        .values(row)
        .onConflictDoUpdate({
          target: [payrollRuleSet.jurisdiction, payrollRuleSet.effectiveFrom],
          set: {
            ruleVersion: row.ruleVersion,
            rules: row.rules,
            origin: row.origin,
            sources: row.sources,
            ratesCarriedFrom: row.ratesCarriedFrom,
            unconfirmed: row.unconfirmed,
            fetchedAt: row.fetchedAt,
          },
        });
      const merged = { ...(current ?? base), ...row };
      known.push(merged);
      known.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      if (current) known.splice(known.indexOf(current), 1);
      written.push(effectiveFrom);
    }
    if (skipped.length)
      this.logger.warn(`無可承接費率的薪資規則期間：${skipped.join(', ')}`);
    if (rejected.size)
      this.logger.warn(
        `官方分級表或費率數值不合理，沿用前期：${[...rejected].join(', ')}`,
      );

    return {
      written,
      skipped,
      rejected: [...rejected],
      latestId: known.at(-1)?.id,
    };
  }

  private async laborFeed(): Promise<{
    general: GradeFeed;
    partTime: GradeFeed;
  }> {
    const empty = { general: emptyFeed(), partTime: emptyFeed() };
    const resources = await this.resources(LABOR_GRADE_DATASET);
    const resource =
      resources.find((item) => item.format === 'JSON') ?? resources[0];
    if (!resource) return empty;
    const payload = await this.fetchJson(resource.url);
    if (!payload) return empty;
    const source = {
      label: `勞工保險投保薪資分級表 (data.gov.tw/dataset/${LABOR_GRADE_DATASET})`,
      url: resource.url,
    };
    const feed = (
      category: (typeof LABOR_CATEGORIES)[keyof typeof LABOR_CATEGORIES],
    ): GradeFeed => {
      const grades = parseLaborGrades(payload, category);

      return {
        grades,
        sources: new Map([...grades.keys()].map((key) => [key, source])),
      };
    };

    return {
      general: feed(LABOR_CATEGORIES.general),
      partTime: feed(LABOR_CATEGORIES.partTime),
    };
  }

  async ingestHolidays() {
    const years = requiredYears(new Date());
    const [currentYear] = years;
    const earliestYear = (await this.hasHolidays(this.db, currentYear - 1))
      ? currentYear
      : currentYear - 1;
    const latest = new Map<number, { revision: number; url: string }>();
    for (const resource of await this.resources(HOLIDAY_CALENDAR_DATASET)) {
      const calendar = holidayCalendarYear(resource.description);
      if (!calendar || calendar.year < earliestYear) continue;
      const known = latest.get(calendar.year);
      if (!known || calendar.revision > known.revision)
        latest.set(calendar.year, {
          revision: calendar.revision,
          url: resource.url,
        });
    }
    const written: number[] = [];
    for (const [year, { url }] of latest) {
      const csv = await this.fetchText(url);
      const holidays = (csv ? parseHolidayCalendar(csv) : []).filter(
        ({ date }) => date.startsWith(`${year}-`),
      );
      if (!holidays.length) continue;
      const wrote = await this.db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`statutory_holiday:${year}`}, 0))`,
        );
        if (year < currentYear && (await this.hasHolidays(tx, year)))
          return false;
        await tx
          .delete(statutoryHoliday)
          .where(like(statutoryHoliday.date, `${year}-%`));
        await tx.insert(statutoryHoliday).values(holidays);

        return true;
      });
      if (wrote) written.push(year);
    }

    return {
      written,
      missing: years.filter((year) => !written.includes(year)),
    };
  }

  async dataIssues(now = new Date()): Promise<PayrollDataIssue[]> {
    const ruleSets = await this.db
      .select({
        effectiveFrom: payrollRuleSet.effectiveFrom,
        checkedAt: payrollRuleSet.checkedAt,
        unconfirmed: payrollRuleSet.unconfirmed,
        rules: payrollRuleSet.rules,
      })
      .from(payrollRuleSet)
      .where(eq(payrollRuleSet.jurisdiction, JURISDICTION))
      .orderBy(asc(payrollRuleSet.effectiveFrom));
    const latest = ruleSets.at(-1);
    const checkedAt = latest?.checkedAt;
    const periods = ruleSets.flatMap(({ effectiveFrom, unconfirmed }) =>
      unconfirmed.length ? [effectiveFrom] : [],
    );
    const required = requiredYears(now);
    const years: string[] = [];
    for (const year of required)
      if (!(await this.hasHolidays(this.db, year))) years.push(String(year));
    const targetYear = Math.max(...required);
    const items = latest ? outdatedYearlyItems(latest.rules, targetYear) : [];

    return [
      ...(!checkedAt || now.getTime() - checkedAt.getTime() > UNCHECKED_ALERT_MS
        ? [{ kind: 'rulesUnchecked' as const }]
        : []),
      ...(periods.length
        ? [{ kind: 'minimumWageUnconfirmed' as const, periods }]
        : []),
      ...(years.length ? [{ kind: 'holidaysMissing' as const, years }] : []),
      ...(items.length
        ? [
            {
              kind: 'yearlyItemsOutdated' as const,
              year: String(targetYear),
              items,
            },
          ]
        : []),
    ];
  }

  private async hasHolidays(db: DrizzleDB | Transaction, year: number) {
    const [row] = await db
      .select({ date: statutoryHoliday.date })
      .from(statutoryHoliday)
      .where(like(statutoryHoliday.date, `${year}-%`))
      .limit(1);

    return !!row;
  }

  private async occupationalFeed(): Promise<GradeFeed> {
    const resources = await this.resources(OCCUPATIONAL_GRADE_DATASET);
    const resource =
      resources.find((item) => item.format === 'JSON') ?? resources[0];
    if (!resource) return emptyFeed();
    const payload = await this.fetchJson(resource.url);
    if (!payload) return emptyFeed();
    const grades = parseOccupationalGrades(payload);
    const source = {
      label: `勞工職業災害保險投保薪資分級表 (data.gov.tw/dataset/${OCCUPATIONAL_GRADE_DATASET})`,
      url: resource.url,
    };

    return {
      grades,
      sources: new Map([...grades.keys()].map((key) => [key, source])),
    };
  }

  private async minimumWageFeed(): Promise<MinimumWageFeed> {
    const resources = await this.resources(MINIMUM_WAGE_DATASET);
    const resource =
      resources.find((item) => item.format === 'JSON') ?? resources[0];
    const payload = resource ? await this.fetchJson(resource.url) : null;
    if (!payload) return { wages: [] };
    const wages = parseMinimumWages(payload);
    if (
      wages.some(
        (wage, index) =>
          index > 0 &&
          (['minimumMonthlyWageCents', 'minimumHourlyWageCents'] as const).some(
            (key) => !plausibleWage(wage[key], wages[index - 1][key]),
          ),
      )
    ) {
      this.logger.warn('最低工資資料出現調降或增加超過一倍，不採用');

      return { wages: [] };
    }

    return {
      wages,
      source: {
        label: `最低(基本)工資之制定與調整經過 (data.gov.tw/dataset/${MINIMUM_WAGE_DATASET})`,
        url: resource.url,
      },
    };
  }

  private async occupationalRateFeed(): Promise<OccupationalRateFeed> {
    const tables: OccupationalRateFeed['tables'] = new Map();
    for (const resource of await this.resources(OCCUPATIONAL_RATE_DATASET)) {
      const effectiveFrom = describedPeriod(resource.description);
      if (
        resource.format !== 'JSON' ||
        !effectiveFrom ||
        tables.has(effectiveFrom)
      )
        continue;
      const payload = await this.fetchJson(resource.url);
      const table = payload ? parseOccupationalRates(payload) : null;
      if (!table) continue;
      tables.set(effectiveFrom, {
        ...table,
        source: {
          label: `勞工職業災害保險適用行業別及費率表 (data.gov.tw/dataset/${OCCUPATIONAL_RATE_DATASET})`,
          url: resource.url,
        },
      });
    }

    return { tables };
  }

  private async laborRateFeed(): Promise<LaborRateFeed> {
    const rates: LaborRateFeed['rates'] = new Map();
    const resource = (await this.resources(LABOR_RATE_DATASET)).find(
      (item) => item.format === 'JSON',
    );
    const effectiveFrom = resource && describedPeriod(resource.description);
    if (!effectiveFrom) return { rates };
    const payload = await this.fetchJson(resource.url);
    const rate = payload ? parseLaborRates(payload) : null;
    if (!rate) return { rates };

    return {
      rates: rates.set(effectiveFrom, rate),
      source: {
        label: `勞就保保險費分擔金額表 (data.gov.tw/dataset/${LABOR_RATE_DATASET})`,
        url: resource.url,
      },
    };
  }

  private async pensionFeed(): Promise<GradeFeed> {
    const resources = await this.resources(PENSION_GRADE_DATASET);
    const resource =
      resources.find((item) => item.format === 'JSON') ?? resources[0];
    if (!resource) return emptyFeed();
    const payload = await this.fetchJson(resource.url);
    if (!payload) return emptyFeed();
    const grades = parsePensionGrades(payload);
    const source = {
      label: `勞工退休金月提繳分級表 (data.gov.tw/dataset/${PENSION_GRADE_DATASET})`,
      url: resource.url,
    };

    return {
      grades,
      sources: new Map([...grades.keys()].map((key) => [key, source])),
    };
  }

  private async healthFeed(since = ''): Promise<GradeFeed> {
    const feed = emptyFeed();
    for (const resource of await this.resources(HEALTH_GRADE_DATASET)) {
      const effectiveFrom = describedPeriod(resource.description);
      if (
        !effectiveFrom ||
        effectiveFrom < since ||
        feed.grades.has(effectiveFrom)
      )
        continue;
      const csv = await this.fetchText(resource.url);
      const grades = csv ? parseHealthGrades(csv) : [];
      if (!grades.length) continue;
      feed.grades.set(effectiveFrom, grades);
      feed.sources.set(effectiveFrom, {
        label: `全民健康保險投保金額分級表 (data.gov.tw/dataset/${HEALTH_GRADE_DATASET})`,
        url: resource.url,
      });
    }

    return feed;
  }

  private async resources(dataset: string) {
    const payload = await this.fetchJson(`${DATA_GOV_DATASET_API}/${dataset}`);

    return payload ? parseDataGovResources(payload) : [];
  }

  private async fetchJson(url: string): Promise<unknown> {
    const body = await this.fetchText(url, 'application/json');
    if (!body) return null;
    try {
      return JSON.parse(body);
    } catch {
      this.logger.warn(`${url} 回傳的 JSON 無法解析`);

      return null;
    }
  }

  private async fetchText(url: string, accept = '*/*') {
    try {
      const res = await fetch(url, {
        headers: { Accept: accept },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        this.logger.warn(`${url} 回應 ${res.status}`);

        return null;
      }
      const body = await res.text();

      return body.trim() ? body : null;
    } catch (error) {
      this.logger.warn(`無法連線至資料來源 ${url}：${String(error)}`);

      return null;
    }
  }
}
