import { HttpException, Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  like,
  lt,
  lte,
  ne,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import {
  assertPayrollUnlocked,
  exportAuditChanges,
  lockOrganization,
  writeAudit,
  type Transaction,
} from '../attendance/attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
  runBatch,
} from '../attendance/attendance-errors.js';
import {
  countedIntervals,
  countedRequestStatuses,
  ADULT_WORKING_AGE,
  ageOn,
  agreedWorkdates,
  childLaborViolation,
  childcareReductionSeconds,
  attendanceIncomplete,
  exceedsConsecutiveWorkdays,
  exceedsStudentWeeklyLimit,
  hasShortRestBetweenShifts,
  lacksWeeklyRest,
  EXTENDED_MONTHLY_OVERTIME_SECONDS,
  intersectIntervals,
  punchedUnpaidBreaks,
  subtractIntervals,
  leadingIntervals,
  MAX_CONSECUTIVE_WORKDAYS,
  MAX_MONTHLY_OVERTIME_SECONDS,
  overlapIntervals,
  maternalNightWork,
  maternalProtectionPeriods,
  nursingAllowanceSeconds,
  overtimeExtensionPeriodOf,
  scheduledWorkIntervals,
  scheduledWorkSeconds,
  summarizeEvents,
  type TimeInterval,
  unreviewedOvertime,
  weekStartOfDate,
  intervalWithinPeriods,
  workPermitRequired,
} from '../attendance/attendance-rules.js';
import {
  averageWeeklyMinutes,
  employmentType,
  loadOneEmployeeHours,
  weeklyMinutesAt,
  weeklyMinutesOf,
  type EmployeeHours,
} from '../attendance/employee-hours.js';
import { findEmployeeById } from '../attendance/employee-lookup.js';
import {
  loadAgreedHolidays,
  loadHolidaySubstitutes,
} from '../attendance/holiday-substitutes.js';
import { annualLeaveDeferrals } from '../attendance/leave-ledger.js';
import {
  effectivePaidPercent,
  isCalendarLeave,
} from '../attendance/leave-rules.js';
import {
  isMedicalLeave,
  loadMedicalLedger,
  medicalPaidSeconds,
} from '../attendance/medical-leave.js';
import {
  DAY_MS,
  platformDateString,
  STORE_UTC_OFFSET,
} from '../common/constants/timezone.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
} from '../common/utils/data-grid-filters.js';
import { orderByDirection } from '../common/utils/data-grid-sort.js';
import {
  attendanceEmployee,
  attendanceEvent,
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceParentalReturn,
  attendanceRequest,
  attendanceSettings,
  statutoryHoliday,
  attendanceShift,
  type AttendanceDayKind,
  type StatutoryLeaveKind,
} from '../db/schema/attendance.js';
import {
  payrollEarning,
  payrollEarningType,
  payrollStatement,
  payrollTerms,
  type PayrollBlocker,
  type PayrollViolation,
  type PayrollSnapshot,
  type PayrollTerms,
} from '../db/schema/payroll.js';
import { user } from '../db/schema/users.js';
import { member, organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { openingWeekdays } from '../common/utils/opening-hours.js';
import {
  countedOvertimeSeconds,
  overtimeBeforeAgreement,
} from '../attendance/overtime-limit.js';
import { lockSharedEmployees } from '../attendance/sibling-stores.js';

import { annualLeaveSettlement } from './annual-leave.js';
import {
  averageDailyWage,
  averageWageBaseCents,
  NEW_PENSION_SYSTEM_START,
  owesNotice,
  owesSeverance,
  terminationPay,
  agreedWageCents,
  caseMonthlyWageCents,
  wageRaiseCents,
  wageReferenceDate,
} from './severance.js';
import {
  PayrollBatchDraftDto,
  PayrollDraftDto,
} from './dto/payroll-draft.dto.js';
import { PayrollBatchReviewDto } from './dto/payroll-review.dto.js';
import {
  PAYROLL_STATEMENT_ENUM_FILTER_FIELDS,
  PAYROLL_STATEMENT_MONTH_FILTER_FIELDS,
  PAYROLL_STATEMENT_STRING_FILTER_FIELDS,
  PayrollStatementPaginationQueryDto,
  type PayrollStatementExportQueryDto,
} from './dto/payroll-statement-pagination-query.dto.js';
import { PayrollTermsDto } from './dto/payroll-terms.dto.js';
import {
  calculatePayroll,
  payrollPeriod,
  recurringAllowanceCents,
  roundRatio,
  type Ratio,
} from './payroll-calculation.js';
import {
  calendarLeaveDailyFloor,
  calendarLeavePay,
  clipToPeriod,
  employmentPeriod,
  exceedsWeeklySchedule,
  intervalSeconds,
  contributionCoverageDays,
  periodWork,
} from './payroll-period.js';
import {
  averageMonthlyWage,
  insurableWages,
  precedingMonths,
} from './insurable-wages.js';
import {
  loadOtherStoreWork,
  otherStoreOnlyDays,
  type SharedDay,
  sharedDayWork,
} from './other-store-work.js';
import { refreshLeaveCaseDailyPay } from './leave-pay.js';
import { PayrollEarningsService } from './payroll-earnings.service.js';
import { PayrollRulesService } from './payroll-rules.service.js';
import { salaryIncomeCents } from './salary-income.js';
import {
  currentGrade,
  deriveInsurance,
  LABOR_INSURANCE_MANDATORY_HEADCOUNT,
  insuranceGrade,
  insuranceViolations,
  laborGradesFor,
  pensionApplicable,
} from './taiwan-rules.js';
import { assertIndependentReview } from '../attendance/review-separation.js';

// 勞工請假規則 §9：只有普通傷病假與非家庭照顧事假可按比例扣全勤；其他法定假別依法不得視為缺勤
const ATTENDANCE_BONUS_DEDUCTIBLE_KINDS: readonly StatutoryLeaveKind[] = [
  'sick',
  'hospitalSick',
  'personal',
];

const knownFullTime = (hours: EmployeeHours, at: Date) => {
  const weeklyMinutes = averageWeeklyMinutes(hours, at);

  return weeklyMinutes !== null && employmentType(weeklyMinutes) === 'fullTime';
};

const worksEveryBusinessDay = (
  employment: { hiredAt: Date; terminatedAt: Date | null },
  { start, end }: { start: Date; end: Date },
  businessDays: Set<number> | null,
  workedDates: Set<string>,
) => {
  const openDates: string[] = [];
  for (
    let time = Math.max(start.getTime(), employment.hiredAt.getTime());
    time <
    Math.min(end.getTime(), employment.terminatedAt?.getTime() ?? Infinity);
    time += DAY_MS
  ) {
    const date = platformDateString(new Date(time));
    if (businessDays?.has((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7))
      openDates.push(date);
  }
  return (
    openDates.length > 0 && openDates.every((date) => workedDates.has(date))
  );
};

interface PayrollSettings {
  overtimeAgreedFrom: string | null;
  overtimeExtensionPeriods: string[];
  occupationalIndustryCode: string | null;
  occupationalExperienceRateMicros: number | null;
  payday: number | null;
  paydayNextMonth: boolean;
  holidays: string[] | null;
}

const NO_PAYROLL_SETTINGS: PayrollSettings = {
  overtimeAgreedFrom: null,
  overtimeExtensionPeriods: [],
  occupationalIndustryCode: null,
  occupationalExperienceRateMicros: null,
  payday: null,
  paydayNextMonth: false,
  holidays: [],
};

const paidOnOf = (
  month: string,
  {
    payday,
    paydayNextMonth,
  }: Pick<PayrollSettings, 'payday' | 'paydayNextMonth'>,
) => {
  if (payday === null) return null;
  const [year, number] = month.split('-').map(Number);
  const target = new Date(
    Date.UTC(year, number - 1 + (paydayNextMonth ? 1 : 0)),
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(payday, lastDay));
  return target.toISOString().slice(0, 10);
};

// 勞保條例 §7：曾達 5 人投保後人數減少仍應續保；§8 II：自願投保後不得中途退保
const laborInsuranceMandatory = async (
  tx: Transaction,
  organizationId: string,
  month: string,
) => {
  const [settings] = await tx
    .select({
      voluntaryFrom: attendanceSettings.voluntaryLaborInsuranceFrom,
    })
    .from(attendanceSettings)
    .where(eq(attendanceSettings.organizationId, organizationId));
  if (settings?.voluntaryFrom && settings.voluntaryFrom <= month) return true;
  const { end } = payrollPeriod(month);
  const employments = await tx
    .select({
      hiredAt: attendanceEmployee.hiredAt,
      terminatedAt: attendanceEmployee.terminatedAt,
    })
    .from(attendanceEmployee)
    .leftJoin(
      attendanceSettings,
      eq(attendanceSettings.organizationId, attendanceEmployee.organizationId),
    )
    .leftJoin(
      member,
      and(
        eq(member.organizationId, attendanceEmployee.organizationId),
        eq(member.userId, attendanceEmployee.userId),
      ),
    )
    .where(
      and(
        or(
          eq(attendanceEmployee.organizationId, organizationId),
          sql`${attendanceSettings.laborInsuranceUnitCode} = (SELECT s.labor_insurance_unit_code FROM attendance_settings s WHERE s.organization_id = ${organizationId})`,
        ),
        or(isNull(member.role), ne(member.role, 'owner')),
        lt(attendanceEmployee.hiredAt, end),
      ),
    );
  if (employments.length < LABOR_INSURANCE_MANDATORY_HEADCOUNT) return false;
  const first = platformDateString(
    new Date(Math.min(...employments.map(({ hiredAt }) => hiredAt.getTime()))),
  ).slice(0, 7);
  for (
    let cursor = month;
    cursor >= first;
    cursor = precedingMonths(cursor, 1)[0]
  ) {
    const period = payrollPeriod(cursor);
    if (
      employments.filter(
        ({ hiredAt, terminatedAt }) =>
          hiredAt < period.end &&
          (!terminatedAt || terminatedAt > period.start),
      ).length >= LABOR_INSURANCE_MANDATORY_HEADCOUNT
    )
      return true;
  }
  return false;
};

export const PAYROLL_STATEMENT_EXPORT_MAX_ROWS = 10_000;

const WEEKS_PER_MONTH = 52 / 12;

const TAX_RESIDENCY_DAYS = 183;

const taiwanStayDays = (staySince: string, periodEnd: Date) => {
  const lastDay = platformDateString(new Date(periodEnd.getTime() - 1));
  const from = [staySince, `${lastDay.slice(0, 4)}-01-01`].sort()[1];

  return from > lastDay
    ? 0
    : (Date.parse(lastDay) - Date.parse(from)) / DAY_MS + 1;
};

const agreedMonthlyWage = (
  terms: Pick<
    PayrollTerms,
    | 'allowanceCents'
    | 'attendanceBonusCents'
    | 'mealAllowanceCents'
    | 'salaryCents'
    | 'salaryType'
  >,
  weeklyMinutes: number,
) =>
  (Number(terms.salaryCents) *
    (terms.salaryType === 'hourly'
      ? (weeklyMinutes / 60) * WEEKS_PER_MONTH
      : 1) +
    Number(recurringAllowanceCents(terms))) /
  100;

const latestAdjustmentMonth = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  if (number < 3) return `${year - 1}-09`;

  return number < 9 ? `${year}-03` : `${year}-09`;
};

const insuranceDeclaredMonth = (month: string, termsEffectiveFrom: Date) => {
  const adjustmentMonth = latestAdjustmentMonth(month);
  const termsMonth = platformDateString(termsEffectiveFrom).slice(0, 7);

  return termsMonth > adjustmentMonth ? termsMonth : adjustmentMonth;
};

// 申報自次月 1 日生效，所以是生效月前一個月的前三個月：2 月申報、3 月生效用 11 月至 1 月
// https://www.mol.gov.tw/1607/1632/1640/78147/post
// https://www.bli.gov.tw/0108787.html
const declarationReferenceMonths = (effectiveMonth: string) =>
  precedingMonths(precedingMonths(effectiveMonth, 1)[0], 3);

// 固定薪資以約定調整後的工資申報，不固定的部分以三個月平均申報
// https://www.bli.gov.tw/0108787.html
const declarationReferenceWage = (
  wages: Awaited<ReturnType<typeof insurableWages>>,
  terms: Parameters<typeof agreedMonthlyWage>[0],
  history: Pick<typeof payrollTerms.$inferSelect, 'effectiveFrom' | 'terms'>[],
) => {
  if (wages.length !== 3) return null;

  const monthTerms = wages.map(({ month }) => {
    const { start } = payrollPeriod(month);

    return (
      history.find(({ effectiveFrom }) => effectiveFrom <= start)?.terms ??
      terms
    );
  });
  if (monthTerms.some(({ salaryType }) => salaryType !== terms.salaryType))
    return null;
  if (terms.salaryType === 'hourly') return averageMonthlyWage(wages);

  const agreedCents = (row: typeof terms) =>
    BigInt(row.salaryCents) + recurringAllowanceCents(row);

  return averageMonthlyWage(
    wages.map(({ cents }, index) => ({
      cents: cents + agreedCents(terms) - agreedCents(monthTerms[index]),
    })),
  );
};

@Injectable()
export class PayrollService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private readonly ruleSets: PayrollRulesService,
    private readonly earnings: PayrollEarningsService,
  ) {}
  async terms(actor: AttendanceActor) {
    return this.db
      .select()
      .from(payrollTerms)
      .where(eq(payrollTerms.organizationId, actor.organizationId))
      .orderBy(desc(payrollTerms.effectiveFrom), desc(payrollTerms.version));
  }

  async saveTerms(actor: AttendanceActor, dto: PayrollTermsDto) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await findEmployeeById(actor, tx, dto.employeeId);
      if (!employee) throw notFoundError();
      const { employeeId, effectiveFrom, ...terms } = dto;
      const date = new Date(`${effectiveFrom}T00:00:00${STORE_UTC_OFFSET}`);
      const ruleSet = await this.ruleSets.resolve(
        tx,
        effectiveFrom.slice(0, 7),
      );
      if (!ruleSet) throw badRequestError('payrollRuleSetMissing');
      const hours = await loadOneEmployeeHours(tx, employee);
      const month = effectiveFrom.slice(0, 7);
      const period = payrollPeriod(month);
      const [[store], monthShifts] = await Promise.all([
        tx
          .select({ openingHours: organization.openingHours })
          .from(organization)
          .where(eq(organization.id, actor.organizationId)),
        tx
          .select()
          .from(attendanceShift)
          .where(
            and(
              eq(attendanceShift.employeeId, employee.id),
              ne(attendanceShift.status, 'cancelled'),
              gte(attendanceShift.startsAt, period.start),
              lt(attendanceShift.startsAt, period.end),
            ),
          ),
      ]);
      const context = {
        age: employee.birthDate
          ? ageOn(employee.birthDate, effectiveFrom)
          : null,
        laborInsuranceMandatory: await laborInsuranceMandatory(
          tx,
          actor.organizationId,
          month,
        ),
        legalStatus: employee.legalStatus,
        month,
        weeklyMinutes: weeklyMinutesAt(hours, date),
        worksEveryBusinessDay: worksEveryBusinessDay(
          employee,
          period,
          openingWeekdays(store?.openingHours ?? null),
          new Set(
            monthShifts
              .filter((shift) => scheduledWorkSeconds(shift) > 0)
              .map((shift) => platformDateString(shift.startsAt)),
          ),
        ),
      };
      const agreedWage = agreedMonthlyWage(terms, context.weeklyMinutes);
      const averageWage =
        declarationReferenceWage(
          await insurableWages(
            tx,
            employeeId,
            declarationReferenceMonths(month),
          ),
          terms,
          await tx
            .select()
            .from(payrollTerms)
            .where(
              and(
                eq(payrollTerms.employeeId, employeeId),
                lt(payrollTerms.effectiveFrom, date),
              ),
            )
            .orderBy(
              desc(payrollTerms.effectiveFrom),
              desc(payrollTerms.version),
            ),
        ) ?? agreedWage;
      const insurance = deriveInsurance(ruleSet.rules, terms.insurance, {
        ...context,
        fullTime: knownFullTime(hours, date),
        referenceWage:
          terms.salaryType === 'hourly'
            ? averageWage
            : Math.max(agreedWage, averageWage),
      });
      const [violation] = insuranceViolations(insurance, context);
      if (violation) throw badRequestError(violation);
      const [successor] = await tx
        .select({ effectiveFrom: payrollTerms.effectiveFrom })
        .from(payrollTerms)
        .where(
          and(
            eq(payrollTerms.employeeId, employeeId),
            gt(payrollTerms.effectiveFrom, date),
          ),
        )
        .orderBy(asc(payrollTerms.effectiveFrom))
        .limit(1);
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        employeeId,
        date,
        successor?.effectiveFrom,
      );
      const [previous] = await tx
        .select()
        .from(payrollTerms)
        .where(
          and(
            eq(payrollTerms.employeeId, employeeId),
            eq(payrollTerms.effectiveFrom, date),
          ),
        )
        .orderBy(desc(payrollTerms.version))
        .limit(1);
      const [row] = await tx
        .insert(payrollTerms)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          employeeId,
          effectiveFrom: date,
          version: (previous?.version ?? 0) + 1,
          terms: {
            ...terms,
            insurance,
            sourceNote: terms.sourceNote?.trim() ?? '',
          },
        })
        .returning();
      await writeAudit(tx, actor, 'payroll.terms', row.id, {
        employeeId,
        effectiveFrom,
      });
      await refreshLeaveCaseDailyPay(tx, actor, employee, date);
      return row;
    });
  }

  async list(
    actor: AttendanceActor,
    mine: boolean,
    query: PayrollStatementPaginationQueryDto,
  ) {
    const { limit = 10, offset = 0 } = query;
    const conditions = [
      eq(payrollStatement.organizationId, actor.organizationId),
    ];
    if (mine) {
      const [employee] = await this.db
        .select()
        .from(attendanceEmployee)
        .where(
          and(
            eq(attendanceEmployee.organizationId, actor.organizationId),
            eq(attendanceEmployee.userId, actor.userId),
          ),
        );
      if (!employee) return { data: [], total: 0 };
      conditions.push(
        eq(payrollStatement.employeeId, employee.id),
        eq(payrollStatement.status, 'published'),
      );
    }
    const { where, orderBy } = this.listQuery(conditions, query);
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({ statement: payrollStatement, employeeEmail: user.email })
        .from(payrollStatement)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, payrollStatement.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(payrollStatement)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, payrollStatement.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(where),
    ]);
    return {
      data: rows.map(({ statement, employeeEmail }) => ({
        ...statement,
        employeeEmail,
      })),
      total,
    };
  }

  async exportStatements(
    actor: AttendanceActor,
    query: PayrollStatementExportQueryDto,
  ) {
    const { where, orderBy } = this.listQuery(
      [eq(payrollStatement.organizationId, actor.organizationId)],
      query,
    );
    const rows = await this.db
      .select({
        employeeName: payrollStatement.employeeName,
        employeeEmail: user.email,
        month: payrollStatement.month,
        paidOn: payrollStatement.paidOn,
        status: payrollStatement.status,
        grossCents: sql<string>`${payrollStatement.snapshot} ->> 'grossCents'`,
        deductionCents: sql<string>`${payrollStatement.snapshot} ->> 'deductionCents'`,
        netCents: sql<string>`${payrollStatement.snapshot} ->> 'netCents'`,
      })
      .from(payrollStatement)
      .innerJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, payrollStatement.employeeId),
      )
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(where)
      .orderBy(...orderBy)
      .limit(PAYROLL_STATEMENT_EXPORT_MAX_ROWS + 1);
    if (rows.length > PAYROLL_STATEMENT_EXPORT_MAX_ROWS)
      throw badRequestError('payrollExportTooLarge', {
        max: PAYROLL_STATEMENT_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'payroll.statements.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          PAYROLL_STATEMENT_STRING_FILTER_FIELDS,
          rows.length,
        ),
      ),
    );

    return rows;
  }

  private listQuery(conditions: SQL[], query: PayrollStatementExportQueryDto) {
    const {
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;
    const fieldMap: Record<string, Column | SQL> = {
      employeeName: payrollStatement.employeeName,
      employeeEmail: user.email,
      month: payrollStatement.month,
      status: payrollStatement.status,
    };
    const where = and(
      ...conditions,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            PAYROLL_STATEMENT_STRING_FILTER_FIELDS,
            [],
            PAYROLL_STATEMENT_ENUM_FILTER_FIELDS,
            [],
            [],
            [],
            [],
            PAYROLL_STATEMENT_MONTH_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: PAYROLL_STATEMENT_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(payrollStatement.employeeName, `%${escapeLike(value)}%`),
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(
            sql`replace(${payrollStatement.month}, '-', '/')`,
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );
    const orderBy = [
      ...(sortBy ? [orderByDirection(fieldMap[sortBy], sortDirection)] : []),
      desc(payrollStatement.month),
      asc(payrollStatement.employeeName),
      asc(payrollStatement.id),
    ];
    return { where, orderBy };
  }

  private async payrollEmployee(
    tx: Transaction,
    actor: Pick<AttendanceActor, 'organizationId'>,
    employeeId: string,
  ) {
    const [employee] = await tx
      .select({ ...getTableColumns(attendanceEmployee), name: user.name })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.id, employeeId),
          eq(attendanceEmployee.organizationId, actor.organizationId),
        ),
      );
    if (!employee) throw notFoundError();
    return employee;
  }

  private async payrollSettings(
    tx: Transaction,
    organizationId: string,
    month: string,
  ): Promise<PayrollSettings> {
    const [settings] = await tx
      .select({
        overtimeAgreedFrom: attendanceSettings.overtimeAgreedFrom,
        overtimeExtensionPeriods: attendanceSettings.overtimeExtensionPeriods,
        occupationalIndustryCode: attendanceSettings.occupationalIndustryCode,
        occupationalExperienceRateMicros:
          attendanceSettings.occupationalExperienceRateMicros,
        payday: attendanceSettings.payday,
        paydayNextMonth: attendanceSettings.paydayNextMonth,
      })
      .from(attendanceSettings)
      .where(eq(attendanceSettings.organizationId, organizationId));
    const holidays = await tx
      .select({ date: statutoryHoliday.date })
      .from(statutoryHoliday)
      .where(like(statutoryHoliday.date, `${month.slice(0, 4)}-%`));
    return {
      ...(settings ?? NO_PAYROLL_SETTINGS),
      holidays: holidays.length
        ? holidays
            .map(({ date }) => date)
            .filter((date) => date.startsWith(month))
        : null,
    };
  }

  async estimateSnapshots(
    organizationId: string,
    month: string,
    employeeIds: string[],
  ): Promise<{ employeeId: string; snapshot: PayrollSnapshot | null }[]> {
    if (!employeeIds.length) return [];

    // https://orm.drizzle.team/docs/transactions
    return this.db.transaction(
      async (tx) => {
        const settings = await this.payrollSettings(tx, organizationId, month);
        const preloaded = {
          leaveTypes: await this.leaveTypesOf(tx, organizationId),
          ruleSet: await this.ruleSets.resolve(tx, month),
        };
        const estimates: {
          employeeId: string;
          snapshot: PayrollSnapshot | null;
        }[] = [];

        for (const employeeId of employeeIds)
          try {
            estimates.push({
              employeeId,
              snapshot: await this.snapshot(
                tx,
                { organizationId },
                employeeId,
                month,
                undefined,
                settings,
                preloaded,
              ),
            });
          } catch (error) {
            if (!(error instanceof HttpException)) throw error;
            estimates.push({ employeeId, snapshot: null });
          }

        return estimates;
      },
      { accessMode: 'read only' },
    );
  }

  private leaveTypesOf(tx: Transaction, organizationId: string) {
    return tx
      .select()
      .from(attendanceLeaveType)
      .where(eq(attendanceLeaveType.organizationId, organizationId))
      .orderBy(asc(attendanceLeaveType.id));
  }

  private async snapshot(
    tx: Transaction,
    actor: Pick<AttendanceActor, 'organizationId'>,
    employeeId: string,
    month: string,
    knownEmployee?: typeof attendanceEmployee.$inferSelect,
    {
      holidays: statutoryHolidays,
      occupationalExperienceRateMicros,
      occupationalIndustryCode,
      overtimeAgreedFrom,
      overtimeExtensionPeriods,
      ...payday
    } = NO_PAYROLL_SETTINGS,
    preloaded?: {
      leaveTypes: (typeof attendanceLeaveType.$inferSelect)[];
      ruleSet: Awaited<ReturnType<PayrollRulesService['resolve']>>;
    },
  ): Promise<PayrollSnapshot> {
    const employee =
      knownEmployee ?? (await this.payrollEmployee(tx, actor, employeeId));
    const holidays =
      statutoryHolidays &&
      [
        ...new Set([
          ...statutoryHolidays,
          ...employee.indigenousHolidays.filter((date) =>
            date.startsWith(month),
          ),
        ]),
      ].sort();
    const { start, end } = payrollPeriod(month);
    const hours = await loadOneEmployeeHours(tx, employee);
    const termsHistory = await tx
      .select()
      .from(payrollTerms)
      .where(
        and(
          eq(payrollTerms.organizationId, actor.organizationId),
          eq(payrollTerms.employeeId, employeeId),
          lte(payrollTerms.effectiveFrom, start),
        ),
      )
      .orderBy(desc(payrollTerms.effectiveFrom), desc(payrollTerms.version));
    const [profile] = termsHistory;
    if (!profile) throw badRequestError('payrollTermsRequired');
    const termsAt = (date: Date) =>
      (termsHistory.find((row) => row.effectiveFrom <= date) ?? profile).terms;
    const adjacentShifts = await tx
      .select()
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, employeeId),
          ne(attendanceShift.status, 'cancelled'),
          gte(attendanceShift.startsAt, new Date(start.getTime() - 7 * DAY_MS)),
          lt(attendanceShift.startsAt, new Date(end.getTime() + 7 * DAY_MS)),
        ),
      )
      .orderBy(asc(attendanceShift.startsAt), asc(attendanceShift.id));
    const shifts = adjacentShifts.filter(
      (shift) =>
        shift.startsAt.getTime() < end.getTime() + DAY_MS &&
        shift.endsAt.getTime() > start.getTime() - DAY_MS,
    );
    const events = shifts.length
      ? await tx
          .select()
          .from(attendanceEvent)
          .where(
            and(
              eq(attendanceEvent.employeeId, employeeId),
              inArray(
                attendanceEvent.shiftId,
                shifts.map((shift) => shift.id),
              ),
            ),
          )
          .orderBy(asc(attendanceEvent.occurredAt), asc(attendanceEvent.id))
      : [];
    const requests = await tx
      .select()
      .from(attendanceRequest)
      .where(
        and(
          eq(attendanceRequest.employeeId, employeeId),
          lt(attendanceRequest.startsAt, new Date(end.getTime() + DAY_MS)),
          sql`${attendanceRequest.endsAt} > ${new Date(start.getTime() - DAY_MS)}`,
        ),
      )
      .orderBy(desc(attendanceRequest.reviewedAt), asc(attendanceRequest.id));
    const leaveTypes =
      preloaded?.leaveTypes ??
      (await this.leaveTypesOf(tx, actor.organizationId));
    const medical = leaveTypes.some((policy) =>
      isMedicalLeave(policy.statutoryKind),
    )
      ? await loadMedicalLedger(tx, employee)
      : null;
    const blockers: PayrollBlocker[] = [];
    const violations: PayrollViolation[] = [];
    const ruleSet = preloaded
      ? preloaded.ruleSet
      : await this.ruleSets.resolve(tx, month);
    if (!ruleSet) throw badRequestError('payrollRuleSetMissing');
    const occupationalAccidentRateMicros =
      occupationalExperienceRateMicros ??
      ruleSet.rules.occupationalIndustryRates?.find(
        ({ code }) => code === occupationalIndustryCode,
      )?.rateMicros ??
      null;
    const insurance = profile.terms.insurance;
    if (
      insurance &&
      (!currentGrade(
        insurance.laborBasis,
        laborGradesFor(ruleSet.rules, insurance),
      ) ||
        !currentGrade(insurance.healthBasis, ruleSet.rules.healthGrades) ||
        !ruleSet.rules.occupationalGrades.includes(insurance.occupationalBasis))
    )
      blockers.push('insuranceBasisOutdated');
    if (insurance?.laborLadder === 'partTime' && knownFullTime(hours, start))
      blockers.push('partTimeLadderRequiresPartTime');
    const laborMandatory =
      !!insurance &&
      (await laborInsuranceMandatory(tx, actor.organizationId, month));
    const declaredWages = insurance
      ? await insurableWages(
          tx,
          employeeId,
          declarationReferenceMonths(
            insuranceDeclaredMonth(month, profile.effectiveFrom),
          ),
        )
      : [];
    const declarationWage = declarationReferenceWage(
      declaredWages,
      profile.terms,
      termsHistory,
    );
    if (insurance && declarationWage !== null) {
      if (
        (insurance.laborCoverage !== 'none' &&
          insurance.laborBasis <
            insuranceGrade(
              declarationWage,
              laborGradesFor(ruleSet.rules, insurance),
            )) ||
        insurance.occupationalBasis <
          insuranceGrade(declarationWage, ruleSet.rules.occupationalGrades) ||
        (insurance.healthBasis > 0 &&
          insurance.healthBasis <
            insuranceGrade(declarationWage, ruleSet.rules.healthGrades)) ||
        (insurance.pensionBasis > 0 &&
          insurance.pensionBasis <
            insuranceGrade(declarationWage, ruleSet.rules.pensionGrades))
      )
        blockers.push('insuranceBasisUnderDeclared');
    }
    const businessDays =
      insurance?.healthBasis === 0
        ? openingWeekdays(
            (
              await tx
                .select({ openingHours: organization.openingHours })
                .from(organization)
                .where(eq(organization.id, actor.organizationId))
            )[0]?.openingHours ?? null,
          )
        : null;
    if (!insurance) blockers.push('insuranceTermsRequired');
    else if (occupationalAccidentRateMicros === null)
      blockers.push('occupationalAccidentRateRequired');
    if (businessDays?.size === 0) blockers.push('openingHoursRequired');
    if (ruleSet.stale) blockers.push('payrollRuleSetStale');
    if (
      profile.terms.salaryType === 'hourly' &&
      ruleSet.unconfirmed.includes('minimumHourlyWageCents')
    )
      blockers.push('minimumWageUnconfirmed');
    const employment = employmentPeriod(
      start,
      end,
      employee.hiredAt,
      employee.terminatedAt,
      profile.terms.monthlyProration,
    );
    if (
      end > new Date() &&
      (!employee.terminatedAt || employee.terminatedAt > new Date())
    )
      blockers.push('payrollPeriodOpen');
    if (
      employment.partial &&
      (profile.terms.salaryType === 'monthly' ||
        recurringAllowanceCents(profile.terms) > 0n) &&
      !profile.terms.monthlyProration
    )
      blockers.push('prorationRequired');
    const calendarLeaves = requests.filter(
      (request) =>
        request.kind === 'leave' &&
        request.status === 'approved' &&
        leaveTypes.some(
          (type) =>
            type.id === request.leaveTypeId &&
            isCalendarLeave(type.statutoryKind),
        ),
    );
    const parentalLeaves = calendarLeaves.filter((request) =>
      leaveTypes.some(
        (type) =>
          type.id === request.leaveTypeId && type.statutoryKind === 'parental',
      ),
    );
    const pendingParentalReturns = leaveTypes.some(
      (type) => type.statutoryKind === 'parental',
    )
      ? (
          await tx
            .select()
            .from(attendanceParentalReturn)
            .where(
              and(
                eq(
                  attendanceParentalReturn.organizationId,
                  actor.organizationId,
                ),
                eq(attendanceParentalReturn.employeeId, employeeId),
                eq(attendanceParentalReturn.status, 'pending'),
              ),
            )
            .orderBy(asc(attendanceParentalReturn.id))
        ).filter(
          (request) =>
            request.returnsAt < end && request.originalEndsAt > start,
        )
      : [];
    if (pendingParentalReturns.length) blockers.push('parentalReturnPending');
    const savedCases = calendarLeaves.length
      ? await tx
          .select()
          .from(attendanceLeaveCase)
          .where(
            and(
              eq(attendanceLeaveCase.organizationId, actor.organizationId),
              eq(attendanceLeaveCase.employeeId, employeeId),
            ),
          )
          .orderBy(asc(attendanceLeaveCase.id))
      : [];
    const coveredStart = Math.max(start.getTime(), employee.hiredAt.getTime());
    const coveredEnd = Math.min(
      end.getTime(),
      employee.terminatedAt?.getTime() ?? Infinity,
    );
    const secondsOnLeave = (leaves: typeof calendarLeaves) =>
      leaves.reduce(
        (sum, leave) =>
          sum +
          intervalSeconds(
            { start: leave.startsAt.getTime(), end: leave.endsAt.getTime() },
            coveredStart,
            coveredEnd,
          ),
        0,
      );
    const calendarSeconds = secondsOnLeave(calendarLeaves);
    const wholeEmploymentOnLeave =
      calendarSeconds > 0 &&
      calendarSeconds * 1000 >= coveredEnd - coveredStart;
    const monthDays = (end.getTime() - start.getTime()) / DAY_MS;
    const calendarDailyFloors = new Map<string, Ratio>();
    const calendarCases: typeof savedCases = [];
    for (const leaveCase of savedCases)
      if (
        calendarLeaves.some(({ leaveCaseId }) => leaveCaseId === leaveCase.id)
      ) {
        const kind = leaveTypes.find(
          ({ id }) => id === leaveCase.leaveTypeId,
        )!.statutoryKind;
        const injury = kind === 'occupationalInjury';
        const from = injury
          ? wageReferenceDate(kind, leaveCase)
          : leaveCase.startsAt;
        const raiseUntil = (to: Date) =>
          injury
            ? wageRaiseCents(tx, employeeId, termsHistory, { from, to })
            : 0n;
        const raiseBeforeLeave = await raiseUntil(leaveCase.startsAt);
        const raise =
          leaveCase.startsAt < start
            ? (await raiseUntil(start)) - raiseBeforeLeave
            : 0n;
        const agreedDailyPay =
          injury && leaveCase.startsAt < start
            ? roundRatio(
                await agreedWageCents(tx, employeeId, profile.terms, from),
                30n,
              )
            : 0n;
        const termsBefore = injury ? termsAt(from) : undefined;
        const raisedDailyPay =
          BigInt(leaveCase.dailyPayCents ?? '0') + roundRatio(raise, 30n);
        calendarCases.push({
          ...leaveCase,
          dailyPayCents:
            leaveCase.dailyPayCents &&
            (agreedDailyPay > raisedDailyPay
              ? agreedDailyPay
              : raisedDailyPay
            ).toString(),
        });
        calendarDailyFloors.set(
          leaveCase.id,
          calendarLeaveDailyFloor(
            profile.terms,
            monthDays,
            wholeEmploymentOnLeave && !employment.partial
              ? secondsOnLeave(
                  calendarLeaves.filter(({ paidPercent }) => !paidPercent),
                )
              : null,
            monthDays < 30
              ? (await caseMonthlyWageCents(tx, kind, leaveCase, {
                  agreedCents:
                    termsBefore?.salaryType === 'monthly'
                      ? await agreedWageCents(tx, employeeId, termsBefore, from)
                      : 0n,
                  raiseCents: raiseBeforeLeave,
                })) + raise
              : 0n,
          ),
        );
      }
    const floorOf = (leaveCaseId: string) =>
      calendarDailyFloors.get(leaveCaseId)!;
    const { payCents: calendarPay, missingPay } = calendarLeavePay(
      calendarLeaves,
      calendarCases,
      coveredStart,
      coveredEnd,
      floorOf,
    );
    if (missingPay) blockers.push('calendarLeavePayRequired');
    const injuryCompensation = calendarLeavePay(
      calendarLeaves.filter((request) =>
        leaveTypes.some(
          (type) =>
            type.id === request.leaveTypeId &&
            type.statutoryKind === 'occupationalInjury',
        ),
      ),
      calendarCases,
      coveredStart,
      coveredEnd,
      floorOf,
    ).payCents;
    const medicalCalendarSeconds = (medical?.segments ?? [])
      .filter((segment) => segment.calendar)
      .reduce(
        (sum, segment) =>
          sum + intervalSeconds(segment, coveredStart, coveredEnd),
        0,
      );
    if (
      !shifts.length &&
      (calendarSeconds + medicalCalendarSeconds) * 1000 <
        coveredEnd - coveredStart
    )
      blockers.push('noShifts');
    const fullMonthlyPay =
      (profile.terms.salaryType === 'monthly'
        ? BigInt(profile.terms.salaryCents)
        : 0n) + recurringAllowanceCents(profile.terms);
    const employedMonthlyPay = roundRatio(
      fullMonthlyPay * BigInt(employment.numerator),
      BigInt(employment.denominator),
    );
    const calendarBasisDays =
      profile.terms.monthlyProration === 'calendarDays' ? monthDays : 30;
    const calendarAmount = roundRatio(
      fullMonthlyPay * BigInt(Math.round(calendarSeconds)),
      BigInt(calendarBasisDays) * 86400n,
    );
    if (
      fullMonthlyPay > 0n &&
      calendarSeconds > 0 &&
      !wholeEmploymentOnLeave &&
      !profile.terms.monthlyProration
    )
      blockers.push('prorationRequired');
    const calendarDeduction =
      wholeEmploymentOnLeave || calendarAmount > employedMonthlyPay
        ? employedMonthlyPay
        : calendarAmount;
    const otherStores = await loadOtherStoreWork(
      tx,
      { id: employeeId, organizationId: actor.organizationId },
      new Date(start.getTime() - 7 * DAY_MS),
      new Date(end.getTime() + 7 * DAY_MS),
    );
    const employerShifts = [...adjacentShifts, ...(otherStores?.shifts ?? [])];
    const days = new Map<
      string,
      {
        seconds: number;
        dayKind: AttendanceDayKind;
        scheduledSeconds: number;
        scheduledOffsetSeconds: number;
        paidLeaveSeconds: number;
        parentalScheduledSeconds: number;
      }
    >();
    const intervalsByDay = new Map<string, TimeInterval[]>();
    const punchedByShift = new Map<string, TimeInterval[]>();
    const dayOffSickByDay = new Map<
      string,
      { intervals: TimeInterval[]; paidSeconds: number }
    >();
    let leaveDeductionSeconds = 0;
    let attendanceDeductibleLeaveSeconds = 0;
    const absenceByDay = new Map<string, number>();
    const overtimeByDay = new Map<string, number>();
    const relevantDays = new Set(
      shifts
        .filter((shift) => shift.startsAt < end && shift.endsAt > start)
        .map((shift) => platformDateString(shift.startsAt)),
    );
    const relevantShiftIds = new Set(
      shifts
        .filter((shift) => relevantDays.has(platformDateString(shift.startsAt)))
        .map((shift) => shift.id),
    );
    if (
      requests.some(
        (request) =>
          ['pending', 'cancellationPending'].includes(request.status) &&
          ((request.startsAt < end && request.endsAt > start) ||
            (request.shiftId !== null &&
              relevantShiftIds.has(request.shiftId))),
      )
    )
      blockers.push('pendingRequests');
    for (const shift of shifts) {
      if (!relevantDays.has(platformDateString(shift.startsAt))) continue;
      const correction = requests.find(
        (request) =>
          request.shiftId === shift.id &&
          request.kind === 'correction' &&
          request.status === 'approved',
      );
      const effective =
        correction?.correctedEvents ??
        events
          .filter((event) => event.shiftId === shift.id)
          .map(({ action, occurredAt, paidBreak }) => ({
            action,
            occurredAt: occurredAt.toISOString(),
            paidBreak,
          }));
      const summary = summarizeEvents(effective, shift);
      if (
        shift.dayKind === 'regularLeave' &&
        summary.workedSeconds > 0 &&
        !requests.some(
          (request) =>
            request.shiftId === shift.id &&
            request.kind === 'overtime' &&
            request.status === 'approved' &&
            request.emergency,
        )
      )
        blockers.push('emergencyDetailsRequired');
      const workIntervals = scheduledWorkIntervals(shift);
      const workSeconds = scheduledWorkSeconds(shift);
      const leaves = requests.filter(
        (request) =>
          request.kind === 'leave' &&
          request.status === 'approved' &&
          request.startsAt < shift.endsAt &&
          request.endsAt > shift.startsAt,
      );
      let leaveSeconds = 0,
        paidLeaveSeconds = 0;
      for (const leave of leaves) {
        const policy = leaveTypes.find((type) => type.id === leave.leaveTypeId);
        if (!policy) blockers.push('leavePolicyRequired');
        for (const overlap of overlapIntervals(
          workIntervals,
          leave.startsAt.getTime(),
          leave.endsAt.getTime(),
        )) {
          const fullSeconds = intervalSeconds(overlap);
          const seconds = intervalSeconds(
            overlap,
            start.getTime(),
            end.getTime(),
          );
          leaveSeconds += fullSeconds;
          if (
            policy &&
            ATTENDANCE_BONUS_DEDUCTIBLE_KINDS.includes(policy.statutoryKind)
          )
            attendanceDeductibleLeaveSeconds += seconds;
          if (!policy || !isCalendarLeave(policy.statutoryKind)) {
            const paidPercent =
              leave.paidPercent ??
              (policy
                ? effectivePaidPercent(policy.statutoryKind, policy.paidPercent)
                : 0);
            const paid =
              policy && isMedicalLeave(policy.statutoryKind) && medical
                ? medicalPaidSeconds(
                    medical.segments,
                    leave.id,
                    Math.max(overlap.start, start.getTime()),
                    Math.min(overlap.end, end.getTime()),
                  )
                : (seconds * paidPercent) / 100;
            const calendarScheduledDeduction =
              profile.terms.salaryType === 'monthly' && medical
                ? medical.segments
                    .filter(
                      (segment) =>
                        segment.calendar && segment.requestId === leave.id,
                    )
                    .reduce(
                      (sum, segment) =>
                        sum +
                        intervalSeconds(
                          {
                            start: Math.max(segment.start, overlap.start),
                            end: Math.min(segment.end, overlap.end),
                          },
                          start.getTime(),
                          end.getTime(),
                        ) *
                          (1 - segment.paidFraction),
                      0,
                    )
                : 0;
            // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=39
            // https://www.mol.gov.tw/1607/28690/2282/2284/2290/7163/post
            if (shift.dayKind === 'workday')
              leaveDeductionSeconds += Math.round(
                seconds - paid - calendarScheduledDeduction,
              );
            if (
              shift.dayKind !== 'workday' &&
              policy &&
              isMedicalLeave(policy.statutoryKind)
            ) {
              const date = platformDateString(shift.startsAt);
              const sick = dayOffSickByDay.get(date);
              dayOffSickByDay.set(date, {
                intervals: [...(sick?.intervals ?? []), overlap],
                paidSeconds: (sick?.paidSeconds ?? 0) + paid,
              });
            } else paidLeaveSeconds += Math.round(paid);
          }
        }
      }
      if (
        attendanceIncomplete({
          dayKind: shift.dayKind,
          leaveSeconds,
          state: summary.state,
          workSeconds,
        })
      )
        blockers.push('incompleteAttendance');
      const counted = countedIntervals(effective, shift);
      if (maternalNightWork(counted, maternalProtectionPeriods(employee)))
        violations.push('maternalNightWork');
      if (
        workPermitRequired(employee.legalStatus) &&
        counted.some(
          (interval) =>
            !intervalWithinPeriods(
              employee.workPermits,
              new Date(interval.start),
              new Date(interval.end),
            ),
        )
      )
        violations.push('workPermitRequired');
      if (
        leaves.some((leave) =>
          counted.some(
            (interval) =>
              interval.start < leave.endsAt.getTime() &&
              interval.end > leave.startsAt.getTime(),
          ),
        )
      )
        blockers.push('overlappingLeaveAttendance');
      const key = platformDateString(shift.startsAt);
      const previous = days.get(key);
      const approvedOvertime = requests
        .filter(
          (request) =>
            request.shiftId === shift.id &&
            request.kind === 'overtime' &&
            request.status === 'approved',
        )
        .map((request) => ({
          start: request.startsAt.getTime(),
          end: request.endsAt.getTime(),
        }));
      const payable = intersectIntervals(counted, [
        ...workIntervals,
        ...approvedOvertime,
      ]);
      if (
        summary.state === 'completed' &&
        unreviewedOvertime(counted, shift, [
          ...approvedOvertime,
          ...requests
            .filter(
              (request) =>
                request.shiftId === shift.id &&
                request.kind === 'overtime' &&
                request.status === 'rejected',
            )
            .map((request) => ({
              start: request.startsAt.getTime(),
              end: request.endsAt.getTime(),
            })),
        ]).length
      )
        blockers.push('unreviewedOvertime');
      intervalsByDay.set(key, [...(intervalsByDay.get(key) ?? []), ...payable]);
      punchedByShift.set(shift.id, payable);
      overtimeByDay.set(
        key,
        (overtimeByDay.get(key) ?? 0) +
          intersectIntervals(counted, approvedOvertime).reduce(
            (sum, interval) => sum + intervalSeconds(interval),
            0,
          ),
      );
      if (shift.dayKind === 'workday' && summary.state === 'completed')
        absenceByDay.set(
          key,
          (absenceByDay.get(key) ?? 0) +
            subtractIntervals(workIntervals, [
              ...payable,
              ...punchedUnpaidBreaks(effective, shift),
              ...leaves.map((leave) => ({
                start: leave.startsAt.getTime(),
                end: leave.endsAt.getTime(),
              })),
            ]).reduce(
              (sum, interval) =>
                sum + intervalSeconds(interval, start.getTime(), end.getTime()),
              0,
            ),
        );
      if (previous && previous.dayKind !== shift.dayKind)
        blockers.push('inconsistentDayKind');
      const scheduledBefore =
        (previous?.scheduledSeconds ?? 0) +
        (previous?.scheduledOffsetSeconds ?? 0);
      const parentalScheduledSeconds = parentalLeaves.reduce(
        (sum, leave) =>
          sum +
          overlapIntervals(
            leadingIntervals(
              workIntervals,
              (8 * 3600 - scheduledBefore) * 1000,
            ),
            leave.startsAt.getTime(),
            leave.endsAt.getTime(),
          ).reduce(
            (total, interval) =>
              total + intervalSeconds(interval, start.getTime(), end.getTime()),
            0,
          ),
        0,
      );
      days.set(key, {
        seconds: (previous?.seconds ?? 0) + summary.workedSeconds,
        dayKind: shift.dayKind,
        scheduledSeconds:
          (previous?.scheduledSeconds ?? 0) +
          scheduledWorkSeconds(shift, start.getTime(), end.getTime()),
        scheduledOffsetSeconds:
          (previous?.scheduledOffsetSeconds ?? 0) +
          scheduledWorkSeconds(shift, -Infinity, start.getTime()),
        paidLeaveSeconds: (previous?.paidLeaveSeconds ?? 0) + paidLeaveSeconds,
        parentalScheduledSeconds:
          (previous?.parentalScheduledSeconds ?? 0) + parentalScheduledSeconds,
      });
    }
    const sharedDays = new Map<string, SharedDay>();
    for (const [key, intervals] of intervalsByDay) {
      const shared =
        otherStores &&
        sharedDayWork(
          shifts
            .filter(({ startsAt }) => platformDateString(startsAt) === key)
            .map((shift) => ({
              ...shift,
              punched: punchedByShift.get(shift.id) ?? [],
            })),
          otherStores,
        );
      const work = periodWork(
        [...intervals, ...(shared?.travels ?? [])],
        start,
        end,
      );
      const day = days.get(key)!;
      if (shared) {
        sharedDays.set(key, shared);
        blockers.push(...shared.blockers);
        work.offsetSeconds += shared.earlierSeconds;
        work.totalSeconds += shared.otherSeconds;
        day.scheduledOffsetSeconds += shared.earlierScheduledSeconds;
      }
      Object.assign(day, work);
    }
    for (const [key, { intervals, paidSeconds }] of dayOffSickByDay)
      Object.assign(days.get(key)!, {
        dayOffSick: {
          ...periodWork(intervals, start, end),
          paidSeconds,
          shiftSeconds: shifts
            .filter((shift) => platformDateString(shift.startsAt) === key)
            .reduce((sum, shift) => sum + scheduledWorkSeconds(shift), 0),
        },
      });
    let absenceSeconds = 0;
    let childcareReductionSecondsTotal = 0;
    for (const [key, absence] of absenceByDay) {
      const nursing = Math.min(
        absence,
        nursingAllowanceSeconds(
          employee.nursingPeriods,
          key,
          overtimeByDay.get(key) ?? 0,
        ),
      );
      const childcare = Math.min(
        absence - nursing,
        childcareReductionSeconds(employee.childcareReductionPeriods, key),
      );
      absenceSeconds += absence - nursing - childcare;
      childcareReductionSecondsTotal += childcare;
      days.get(key)!.paidLeaveSeconds += nursing;
    }
    if (exceedsWeeklySchedule(employerShifts, start, end))
      blockers.push('weeklyScheduleRequiresReview');
    const monthWeeks = [
      weekStartOfDate(platformDateString(start)),
      weekStartOfDate(platformDateString(new Date(end.getTime() - 1))),
    ];
    const monthWeekShifts = employerShifts.filter((shift) => {
      const week = weekStartOfDate(platformDateString(shift.startsAt));
      return week >= monthWeeks[0] && week <= monthWeeks[1];
    });
    if (employee.legalStatus !== 'national' && !employee.taiwanStaySince)
      blockers.push('taiwanStaySinceRequired');
    if (!employee.birthDate) blockers.push('birthDateRequired');
    else if (
      ageOn(employee.birthDate, platformDateString(start)) < ADULT_WORKING_AGE
    ) {
      const violation = childLaborViolation(monthWeekShifts);
      if (violation) violations.push(violation);
    }
    if (lacksWeeklyRest(monthWeekShifts)) violations.push('weeklyRestRequired');
    const agreedHolidays = await loadAgreedHolidays(
      tx,
      [employee],
      platformDateString(
        new Date(start.getTime() - MAX_CONSECUTIVE_WORKDAYS * DAY_MS),
      ),
      platformDateString(
        new Date(end.getTime() + MAX_CONSECUTIVE_WORKDAYS * DAY_MS),
      ),
    );
    if (
      exceedsConsecutiveWorkdays(
        agreedWorkdates(employerShifts, agreedHolidays.get(employee.id) ?? []),
        (date) =>
          date >= platformDateString(start) && date < platformDateString(end),
      )
    )
      violations.push('consecutiveWorkdaysExceeded');
    if (
      hasShortRestBetweenShifts(
        employerShifts,
        (shift) => shift.startsAt >= start && shift.startsAt < end,
      )
    )
      violations.push('shiftRestTooShort');
    // 補假期日由勞雇協商、法無期限（細則 §23-1 II），只有離職後才補不了；逐月擋會逼店家先排下個月的班
    const substitutes =
      employee.terminatedAt &&
      employee.terminatedAt >= start &&
      employee.terminatedAt < end
        ? await loadHolidaySubstitutes(
            tx,
            [employee],
            platformDateString(employee.hiredAt),
            platformDateString(new Date(employee.terminatedAt.getTime() - 1)),
          )
        : null;
    if (
      substitutes?.owed
        .get(employee.id)
        ?.some(
          (date) => !substitutes.rows.some((row) => row.holidayDate === date),
        )
    )
      blockers.push('holidaySubstituteRequired');
    if (holidays === null) blockers.push('holidayCalendarMissing');
    else if (
      shifts.some(
        (shift) =>
          shift.dayKind === 'workday' &&
          shift.startsAt >= start &&
          shift.startsAt < end &&
          holidays.includes(platformDateString(shift.startsAt)),
      )
    )
      blockers.push('holidayDayKindRequired');
    if (insurance)
      blockers.push(
        ...insuranceViolations(insurance, {
          age: employee.birthDate
            ? ageOn(employee.birthDate, platformDateString(start))
            : null,
          laborInsuranceMandatory: laborMandatory,
          legalStatus: employee.legalStatus,
          month,
          weeklyMinutes: weeklyMinutesAt(hours, end),
          worksEveryBusinessDay: worksEveryBusinessDay(
            employee,
            { start, end },
            businessDays,
            new Set(
              [...days]
                .filter(
                  ([, day]) => day.seconds > 0 || day.scheduledSeconds > 0,
                )
                .map(([date]) => date),
            ),
          ),
        }),
      );
    if (employee.legalStatus === 'foreignStudent') {
      const firstWeek = weekStartOfDate(platformDateString(start));
      const lastWeek = weekStartOfDate(
        platformDateString(new Date(end.getTime() - 1)),
      );
      const studentDays = [
        ...[...days].map(([date, { seconds }]) => ({ date, seconds })),
        ...adjacentShifts
          .map((shift) => ({
            date: platformDateString(shift.startsAt),
            seconds: scheduledWorkSeconds(shift),
          }))
          .filter(({ date }) => !days.has(date)),
        ...[
          ...(otherStores?.shifts ?? []),
          ...(otherStores?.otherEmployerShifts ?? []),
        ].map((shift) => ({
          date: platformDateString(shift.startsAt),
          seconds: scheduledWorkSeconds(shift),
        })),
      ].filter(({ date }) => {
        const week = weekStartOfDate(date);
        return week >= firstWeek && week <= lastWeek;
      });
      if (exceedsStudentWeeklyLimit(studentDays, employee.studentVacations))
        violations.push('studentWeeklyHoursExceeded');
    }
    const annualPolicies = leaveTypes.filter(
      (policy) => policy.statutoryKind === 'annual',
    );
    const annualRequests = annualPolicies.length
      ? await tx
          .select()
          .from(attendanceRequest)
          .where(
            and(
              eq(attendanceRequest.employeeId, employeeId),
              inArray(
                attendanceRequest.leaveTypeId,
                annualPolicies.map((policy) => policy.id),
              ),
              inArray(attendanceRequest.status, countedRequestStatuses),
            ),
          )
          .orderBy(asc(attendanceRequest.id))
      : [];
    const annualDeferrals = annualPolicies.length
      ? await annualLeaveDeferrals(tx, [employeeId])
      : [];
    const annual = annualPolicies.length
      ? annualLeaveSettlement({
          hiredAt: employee.hiredAt,
          terminatedAt: employee.terminatedAt,
          weeklyMinutesAt: weeklyMinutesOf(hours),
          start,
          end,
          leaves: annualRequests,
          deferredPeriodStarts: annualDeferrals.map(
            (deferral) => deferral.periodStart,
          ),
        })
      : [];
    if (medical && profile.terms.salaryType === 'monthly') {
      for (const segment of medical.segments.filter((item) => item.calendar)) {
        const seconds = intervalSeconds(segment, coveredStart, coveredEnd);
        leaveDeductionSeconds += Math.round(
          (seconds / 3) * (1 - segment.paidFraction),
        );
      }
      if (fullMonthlyPay > 0n)
        leaveDeductionSeconds = Math.min(
          leaveDeductionSeconds,
          Math.max(
            0,
            Number(
              roundRatio(
                (employedMonthlyPay - calendarDeduction) * 864000n,
                fullMonthlyPay,
              ),
            ),
          ),
        );
    }
    const contributionDays = contributionCoverageDays(
      start,
      end,
      employee.hiredAt,
      employee.terminatedAt,
      parentalLeaves,
    );
    const employmentHealthCharged =
      employment.healthCharged &&
      !parentalLeaves.some(
        (leave) => leave.startsAt < end && leave.endsAt >= end,
      );
    const paidOn = paidOnOf(month, payday);
    if (!paidOn) blockers.push('paydayRequired');
    if (
      overtimeBeforeAgreement(
        [...days].map(([date, day]) => ({
          date,
          dayKind: day.dayKind,
          seconds:
            day.seconds &&
            day.seconds + (sharedDays.get(date)?.earlierSeconds ?? 0),
        })),
        overtimeAgreedFrom,
      )
    )
      violations.push('overtimeAgreementRequired');
    const monthlyOvertimeLimitSeconds = overtimeExtensionPeriodOf(
      overtimeExtensionPeriods,
      Number(month.slice(0, 4)),
      Number(month.slice(5, 7)) - 1,
    )
      ? EXTENDED_MONTHLY_OVERTIME_SECONDS
      : MAX_MONTHLY_OVERTIME_SECONDS;
    if (
      otherStores &&
      [
        ...[...days].map(([date, { dayKind, seconds }]) => ({
          date,
          dayKind,
          seconds: seconds + (sharedDays.get(date)?.otherSeconds ?? 0),
        })),
        ...otherStoreOnlyDays(otherStores, new Set(days.keys())),
      ]
        .filter(({ date }) => date.startsWith(month))
        .reduce((sum, day) => sum + countedOvertimeSeconds(day), 0) >
        monthlyOvertimeLimitSeconds
    )
      violations.push('monthlyOvertimeExceeded');
    // 扣繳、補充保費與居住者身分都以給付時點認定，不看薪資月份
    const taxDate = paidOn ?? platformDateString(new Date(end.getTime() - 1));
    const taxYear = Number(taxDate.slice(0, 4));
    const taxRuleSet =
      taxDate.slice(0, 7) === month
        ? ruleSet
        : ((await this.ruleSets.resolve(tx, taxDate.slice(0, 7))) ?? ruleSet);
    const rules = {
      ...ruleSet.rules,
      withholdingRateBp: taxRuleSet.rules.withholdingRateBp,
      withholdingExemptTaxCents: taxRuleSet.rules.withholdingExemptTaxCents,
      withholdingTable: taxRuleSet.rules.withholdingTable,
      healthSupplementRateBp: taxRuleSet.rules.healthSupplementRateBp,
    };
    const nonResident =
      employee.legalStatus !== 'national' &&
      (!employee.taiwanStaySince ||
        taiwanStayDays(
          employee.taiwanStaySince,
          new Date(
            Date.parse(`${taxDate}T00:00:00${STORE_UTC_OFFSET}`) + DAY_MS,
          ),
        ) < TAX_RESIDENCY_DAYS);
    const earnings = await tx
      .select({
        name: payrollEarningType.name,
        category: payrollEarningType.category,
        amountCents: payrollEarning.amountCents,
      })
      .from(payrollEarning)
      .innerJoin(
        payrollEarningType,
        eq(payrollEarningType.id, payrollEarning.earningTypeId),
      )
      .where(
        and(
          eq(payrollEarning.employeeId, employeeId),
          eq(payrollEarning.month, month),
        ),
      )
      .orderBy(asc(payrollEarningType.name), asc(payrollEarning.id));
    const hasBonus = earnings.some(({ category }) => category === 'bonus');
    const bonusYearToDateCents = hasBonus
      ? (
          await tx
            .select({ snapshot: payrollStatement.snapshot })
            .from(payrollStatement)
            .where(
              and(
                eq(payrollStatement.employeeId, employeeId),
                eq(payrollStatement.status, 'published'),
                like(payrollStatement.paidOn, `${taxYear}-%`),
                ne(payrollStatement.month, month),
              ),
            )
        )
          .flatMap(({ snapshot }) => snapshot.lines)
          .filter(({ code }) => code === 'bonus')
          .reduce((sum, { amountCents }) => sum + BigInt(amountCents), 0n)
          .toString()
      : '0';
    if (
      (insurance?.taxMethod === 'table' || hasBonus) &&
      rules.withholdingTable.year !== taxYear
    )
      blockers.push('withholdingTableOutdated');
    const payroll = (severance?: ReturnType<typeof terminationPay>) => {
      const { annualLeavePayoutCents, ...statement } = calculatePayroll(
        rules,
        profile.terms,
        [...days.values()].filter(
          (day) =>
            day.seconds > 0 ||
            day.scheduledSeconds > 0 ||
            day.paidLeaveSeconds > 0,
        ),
        leaveDeductionSeconds,
        {
          absenceSeconds,
          // 性平法 §21 II：育兒減少的工時不得視為缺勤而影響全勤獎金
          childcareReductionSeconds: childcareReductionSecondsTotal,
          attendanceDeductibleSeconds:
            attendanceDeductibleLeaveSeconds + absenceSeconds,
          earnings,
          bonusYearToDateCents,
          ...employment,
          // 育兒留停期間雇主負擔免繳、勞工負擔遞延三年（性平法 §16），都不從薪資扣
          coverageDays: contributionDays,
          healthCharged: employmentHealthCharged,
          contributionDays,
          nonResident,
          severance,
          occupationalAccidentRateMicros,
          annualLeavePayouts: annual.map((settlement) => ({
            minutes: settlement.unusedMinutes,
            terms: termsAt(new Date(settlement.wageDate)),
          })),
          calendarLeaveDeductionCents: calendarDeduction.toString(),
          calendarLeavePayCents: (calendarPay - injuryCompensation).toString(),
          injuryCompensationCents: injuryCompensation.toString(),
          monthlyOvertimeLimitSeconds,
        },
      );
      return { annualLeavePayoutCents, statement };
    };
    const { annualLeavePayoutCents, statement: wages } = payroll();
    const terminatedAt =
      employee.terminatedAt &&
      employee.terminatedAt >= start &&
      employee.terminatedAt < end
        ? employee.terminatedAt
        : null;
    let severance: ReturnType<typeof terminationPay> | undefined;
    if (terminatedAt && !employee.terminationReason)
      blockers.push('terminationReasonRequired');
    else if (
      terminatedAt &&
      (owesSeverance(employee.terminationReason) ||
        owesNotice(employee.terminationReason))
    ) {
      const pensionScheme = pensionApplicable(employee.legalStatus);
      const legacySeniority =
        pensionScheme && employee.hiredAt < NEW_PENSION_SYSTEM_START;
      // 契約終止時才發的特休未休工資屬終止後所得，不計入平均工資；年度終結發的要計入
      const terminationAnnualPay = annual.reduce(
        (sum, settlement, index) =>
          settlement.endsAt === terminatedAt.toISOString()
            ? sum + BigInt(annualLeavePayoutCents[index])
            : sum,
        0n,
      );
      const averageWage = legacySeniority
        ? null
        : await averageDailyWage(tx, {
            medicalSegments: medical?.segments ?? [],
            employee,
            terminatedAt,
            currentMonth: month,
            currentWageCents:
              averageWageBaseCents(wages) - terminationAnnualPay,
            termsAt,
            hourly: profile.terms.salaryType === 'hourly',
          });
      if (legacySeniority) blockers.push('legacySeniorityUnsupported');
      else if (averageWage === null)
        blockers.push('averageWageStatementsRequired');
      else {
        if (rules.withholdingTable.year !== taxYear)
          blockers.push('withholdingTableOutdated');
        severance = terminationPay({
          averageWage,
          employee,
          pensionScheme,
          terminatedAt,
          terms: profile.terms,
          weeklyMinutes: weeklyMinutesAt(hours, terminatedAt),
          table: rules.withholdingTable,
          nonResident,
          exemptTaxCents: BigInt(rules.withholdingExemptTaxCents),
        });
      }
    }
    const calculated = severance ? payroll(severance).statement : wages;
    const allViolations = [
      ...new Set([...violations, ...calculated.violations]),
    ];
    const relevantShifts = shifts.filter(({ id }) => relevantShiftIds.has(id));
    const affectsPeriod = (from: number, to: number) =>
      [{ startsAt: start, endsAt: end }, ...relevantShifts].some(
        ({ startsAt, endsAt }) =>
          from < endsAt.getTime() && to > startsAt.getTime(),
      );
    return {
      ...calculated,
      ...(severance && {
        retirementIncomeCents: severance.retirementIncomeCents,
      }),
      nonResident,
      ...(paidOn && { paidOn }),
      annualLeaveSettlements: annual.map(
        ({ endsAt, startsAt, unusedMinutes }, index) => ({
          startsAt,
          endsAt,
          unusedMinutes,
          amountCents: annualLeavePayoutCents[index],
        }),
      ),
      terms: profile.terms,
      ruleVersion: ruleSet.ruleVersion,
      blockers: [...new Set([...blockers, ...calculated.blockers])],
      violations: allViolations,
      sourceFingerprint: createHash('sha256')
        .update(
          JSON.stringify({
            // 改到計算結果就要換版號，否則覆核過的舊草稿會以舊算法通過發布
            calculationVersion: 'statutory-automation-12',
            overtimeAgreedFrom,
            overtimeExtensionPeriods,
            occupationalAccidentRateMicros,
            paidOn,
            holidays,
            laborMandatory,
            businessDays: businessDays && [...businessDays],
            medical: medical?.segments.filter((segment) =>
              affectsPeriod(segment.start, segment.end),
            ),
            profile,
            ruleSet: rules,
            // 前後月的班次、打卡與申請不影響這個月的金額，跨月才看得出的違規由 violations 代表；
            // 整份放進來，月初試算的草稿一有人打卡或改下個月的班就不能發布
            shifts: relevantShifts,
            violations: allViolations,
            events: events.filter(
              ({ shiftId }) =>
                shiftId !== null && relevantShiftIds.has(shiftId),
            ),
            requests: requests
              .filter(
                (request) =>
                  (request.shiftId !== null &&
                    relevantShiftIds.has(request.shiftId)) ||
                  affectsPeriod(
                    request.startsAt.getTime(),
                    request.endsAt.getTime(),
                  ),
              )
              .map((request) =>
                leaveTypes.some(
                  (type) =>
                    type.id === request.leaveTypeId &&
                    type.statutoryKind === 'parental',
                )
                  ? clipToPeriod(request, start, end)
                  : request,
              ),
            pendingParentalReturns,
            leaveTypes,
            employee,
            calendarCases,
            annual,
            termsHistory,
            substitutes,
            severance,
            earnings,
            bonusYearToDateCents,
            ...(sharedDays.size && { sharedDays: [...sharedDays] }),
          }),
        )
        .digest('hex'),
    };
  }

  async employerHealthSupplement(actor: AttendanceActor, month: string) {
    const { start, end } = payrollPeriod(month);
    const ruleSet = await this.ruleSets.resolve(this.db, month);
    if (!ruleSet) throw badRequestError('payrollRuleSetMissing');
    const [paid, insuredStatements, employees] = await Promise.all([
      this.db
        .select({ snapshot: payrollStatement.snapshot })
        .from(payrollStatement)
        .where(
          and(
            eq(payrollStatement.organizationId, actor.organizationId),
            eq(payrollStatement.status, 'published'),
            gte(payrollStatement.paidOn, `${month}-01`),
            lt(payrollStatement.paidOn, platformDateString(end)),
          ),
        ),
      this.db
        .select({
          employeeId: payrollStatement.employeeId,
          snapshot: payrollStatement.snapshot,
        })
        .from(payrollStatement)
        .where(
          and(
            eq(payrollStatement.organizationId, actor.organizationId),
            eq(payrollStatement.status, 'published'),
            eq(payrollStatement.month, month),
          ),
        ),
      this.db
        .select({
          id: attendanceEmployee.id,
          terminatedAt: attendanceEmployee.terminatedAt,
        })
        .from(attendanceEmployee)
        .where(
          and(
            eq(attendanceEmployee.organizationId, actor.organizationId),
            lt(attendanceEmployee.hiredAt, end),
            or(
              isNull(attendanceEmployee.terminatedAt),
              gt(attendanceEmployee.terminatedAt, start),
            ),
          ),
        ),
    ]);
    const salaryCents = paid.reduce(
      (sum, { snapshot }) => sum + salaryIncomeCents(snapshot),
      0n,
    );
    const insuredCents = insuredStatements.reduce(
      (sum, { employeeId, snapshot }) => {
        const employee = employees.find(({ id }) => id === employeeId);
        const insuredAtMonthEnd =
          !!employee &&
          (!employee.terminatedAt || employee.terminatedAt >= end);
        return insuredAtMonthEnd && snapshot.terms.insurance
          ? sum + BigInt(snapshot.terms.insurance.healthBasis) * 100n
          : sum;
      },
      0n,
    );
    const base = salaryCents > insuredCents ? salaryCents - insuredCents : 0n;
    return {
      month,
      salaryCents: salaryCents.toString(),
      insuredCents: insuredCents.toString(),
      premiumCents: (
        ((base * BigInt(ruleSet.rules.healthSupplementRateBp) + 500000n) /
          1000000n) *
        100n
      ).toString(),
      unpublishedEmployees: employees.filter(
        ({ id }) =>
          !insuredStatements.some(({ employeeId }) => employeeId === id),
      ).length,
    };
  }

  async draft(
    actor: AttendanceActor,
    dto: PayrollDraftDto,
    {
      keepBlankReason = false,
      skipReviewed = false,
      skipUnscheduled = false,
    } = {},
  ) {
    const reason = dto.reason?.trim() ?? '';
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [existing] = await tx
        .select()
        .from(payrollStatement)
        .where(
          and(
            eq(payrollStatement.organizationId, actor.organizationId),
            eq(payrollStatement.idempotencyKey, dto.idempotencyKey),
          ),
        );
      if (existing) {
        if (
          existing.employeeId !== dto.employeeId ||
          existing.month !== dto.month ||
          existing.reason !== reason
        )
          throw conflictError('idempotencyConflict');
        return existing;
      }
      const employee = await this.payrollEmployee(tx, actor, dto.employeeId);
      const period = payrollPeriod(dto.month);
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        dto.employeeId,
        period.start,
        period.end,
      );
      if (skipReviewed) {
        const [reviewed] = await tx
          .select({ id: payrollStatement.id })
          .from(payrollStatement)
          .where(
            and(
              eq(payrollStatement.employeeId, dto.employeeId),
              eq(payrollStatement.month, dto.month),
              eq(payrollStatement.status, 'reviewed'),
            ),
          );
        if (reviewed) throw conflictError('payrollReviewed');
      }
      if (dto.earnings)
        await this.earnings.replaceEarnings(
          tx,
          actor,
          dto.employeeId,
          dto.month,
          dto.earnings,
        );
      await lockSharedEmployees(tx, [dto.employeeId]);
      const snapshot = await this.snapshot(
        tx,
        actor,
        dto.employeeId,
        dto.month,
        employee,
        await this.payrollSettings(tx, actor.organizationId, dto.month),
      );
      if (skipUnscheduled && snapshot.blockers.includes('noShifts'))
        throw badRequestError('noShifts');
      const calculation = {
        employeeName: employee.name,
        idempotencyKey: dto.idempotencyKey,
        status: 'draft' as const,
        snapshot,
        paidOn: snapshot.paidOn ?? null,
        createdBy: actor.userId,
        reviewedBy: null,
        reviewedAt: null,
      };
      const [row] = await tx
        .insert(payrollStatement)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          employeeId: dto.employeeId,
          month: dto.month,
          ...calculation,
          reason,
        })
        .onConflictDoUpdate({
          target: [payrollStatement.employeeId, payrollStatement.month],
          set:
            keepBlankReason && !reason
              ? calculation
              : { ...calculation, reason },
        })
        .returning();
      await writeAudit(tx, actor, 'payroll.draft', row.id, {
        employeeId: dto.employeeId,
        month: dto.month,
        idempotencyKey: dto.idempotencyKey,
      });
      return row;
    });
  }

  async draftBatch(
    actor: AttendanceActor,
    { month, reason }: PayrollBatchDraftDto,
  ) {
    const period = payrollPeriod(month);
    const employees = await this.db
      .select({ id: attendanceEmployee.id })
      .from(attendanceEmployee)
      .where(
        and(
          eq(attendanceEmployee.organizationId, actor.organizationId),
          lt(attendanceEmployee.hiredAt, period.end),
          or(
            isNull(attendanceEmployee.terminatedAt),
            gt(attendanceEmployee.terminatedAt, period.start),
          ),
        ),
      )
      .orderBy(asc(attendanceEmployee.id));
    return runBatch(
      employees.map(({ id }) => id),
      (employeeId) =>
        this.draft(
          actor,
          { employeeId, idempotencyKey: randomUUID(), month, reason },
          { keepBlankReason: true, skipReviewed: true, skipUnscheduled: true },
        ),
    );
  }

  transitionBatch(
    actor: AttendanceActor,
    status: 'reviewed' | 'published',
    { ids, reason, acknowledgedViolations }: PayrollBatchReviewDto,
  ) {
    return runBatch(ids, (id) =>
      this.transition(actor, id, status, reason, acknowledgedViolations),
    );
  }

  async transition(
    actor: AttendanceActor,
    id: string,
    status: 'reviewed' | 'published',
    reason = '',
    acknowledgedViolations: PayrollViolation[] = [],
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [row] = await tx
        .select()
        .from(payrollStatement)
        .where(
          and(
            eq(payrollStatement.id, id),
            eq(payrollStatement.organizationId, actor.organizationId),
          ),
        );
      if (!row) throw notFoundError();
      if (row.status === status) return row;
      const subject = await this.payrollEmployee(tx, actor, row.employeeId);
      await assertIndependentReview(tx, actor, 'payslip', [subject.userId]);
      if (status === 'reviewed')
        await assertIndependentReview(
          tx,
          actor,
          'payslip',
          [row.createdBy, subject.userId],
          'cannotReviewOwnDraft',
        );
      if (row.status !== (status === 'reviewed' ? 'draft' : 'reviewed'))
        throw conflictError('invalidPayrollState');
      await lockSharedEmployees(tx, [row.employeeId]);
      const current = await this.snapshot(
        tx,
        actor,
        row.employeeId,
        row.month,
        subject,
        await this.payrollSettings(tx, actor.organizationId, row.month),
      );
      if (
        current.ruleVersion !== row.snapshot.ruleVersion ||
        current.sourceFingerprint !== row.snapshot.sourceFingerprint
      )
        throw conflictError('payrollSourceChanged');
      if (current.blockers.length) throw conflictError('payrollBlocked');
      const violations = current.violations ?? [];
      if (
        status === 'reviewed' &&
        violations.some(
          (violation) => !acknowledgedViolations.includes(violation),
        )
      )
        throw conflictError('payrollViolationsUnacknowledged');
      const [result] = await tx
        .update(payrollStatement)
        .set(
          status === 'reviewed'
            ? { status, reviewedBy: actor.userId, reviewedAt: new Date() }
            : { status, publishedAt: new Date() },
        )
        .where(eq(payrollStatement.id, id))
        .returning();
      await writeAudit(tx, actor, `payroll.${status}`, id, {
        reason: reason.trim(),
        ...(status === 'reviewed' &&
          violations.length && { acknowledgedViolations: violations }),
      });
      if (status === 'published')
        await refreshLeaveCaseDailyPay(
          tx,
          actor,
          subject,
          payrollPeriod(row.month).end,
        );
      return result;
    });
  }
}
