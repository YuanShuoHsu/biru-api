import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { attendanceEmployee } from './attendance.js';
import { organization } from './organizations.js';

export const PAYROLL_EARNING_LINE_CODES = [
  'basePay',
  'allowance',
  'attendanceBonus',
  'mealAllowance',
  'otherWage',
  'bonus',
  'overtimePay',
  'holidayPay',
  'dayOffSickPay',
  'calendarLeavePay',
  'injuryCompensation',
  'annualLeavePay',
  'severancePay',
  'noticePay',
  'roundingAdjustment',
] as const;

export const PAYROLL_DEDUCTION_LINE_CODES = [
  'leaveDeduction',
  'absenceDeduction',
  'childcareReductionDeduction',
  'laborInsurance',
  'healthInsurance',
  'healthSupplement',
  'voluntaryPension',
  'withholding',
  'retirementWithholding',
  'otherDeduction',
] as const;

export const PAYROLL_EMPLOYER_COST_CODES = [
  'laborInsurance',
  'employmentInsurance',
  'healthInsurance',
  'occupationalAccident',
  'wageGuarantee',
] as const;

export type PayrollEmployerCostCode =
  (typeof PAYROLL_EMPLOYER_COST_CODES)[number];

export type PayrollEarningLineCode =
  (typeof PAYROLL_EARNING_LINE_CODES)[number];
export type PayrollDeductionLineCode =
  (typeof PAYROLL_DEDUCTION_LINE_CODES)[number];
export type PayrollLineCode = PayrollEarningLineCode | PayrollDeductionLineCode;

export const PAYROLL_EARNING_CATEGORIES = ['wage', 'bonus'] as const;

export type PayrollEarningCategory =
  (typeof PAYROLL_EARNING_CATEGORIES)[number];

export const PAYROLL_BLOCKERS = [
  'averageWageStatementsRequired',
  'belowMinimumWage',
  'birthDateRequired',
  'calendarLeavePayRequired',
  'emergencyDetailsRequired',
  'employmentInsuranceExemptionInvalid',
  'employmentInsuranceIneligible',
  'employmentInsuranceRequired',
  'healthInsuranceExemptionInvalid',
  'healthInsuranceRequired',
  'healthSupplementExemptionInvalid',
  'holidayCalendarMissing',
  'holidayDayKindRequired',
  'holidaySubstituteRequired',
  'incompleteAttendance',
  'inconsistentDayKind',
  'insuranceBasisOutdated',
  'insuranceBasisUnderDeclared',
  'insuranceTermsRequired',
  'laborInsuranceExemptionInvalid',
  'laborInsuranceRequired',
  'leavePolicyRequired',
  'legacySeniorityUnsupported',
  'minimumWageUnconfirmed',
  'negativeNetPay',
  'noShifts',
  'occupationalAccidentRateRequired',
  'openingHoursRequired',
  'otherStoreAttendancePending',
  'overlappingLeaveAttendance',
  'parentalReturnPending',
  'partTimeLadderRequiresPartTime',
  'payrollPeriodOpen',
  'paydayRequired',
  'payrollRuleSetStale',
  'pendingRequests',
  'pensionIneligible',
  'pensionRequired',
  'prorationRequired',
  'storeTravelTimeRequired',
  'taiwanStaySinceRequired',
  'terminationReasonRequired',
  'unreviewedOvertime',
  'unsupportedDayKind',
  'weeklyScheduleRequiresReview',
  'withholdingTableOutdated',
] as const;

export type PayrollBlocker = (typeof PAYROLL_BLOCKERS)[number];

export const PAYROLL_VIOLATIONS = [
  'childLaborHoursExceeded',
  'childLaborNightWork',
  'childLaborRestDay',
  'consecutiveWorkdaysExceeded',
  'dailyHoursExceeded',
  'maternalNightWork',
  'monthlyOvertimeExceeded',
  'overtimeAgreementRequired',
  'shiftRestTooShort',
  'studentWeeklyHoursExceeded',
  'weeklyRestRequired',
  'workPermitRequired',
] as const;

export type PayrollViolation = (typeof PAYROLL_VIOLATIONS)[number];

export const EMPLOYMENT_INSURANCE_EXEMPTIONS = [
  'publicInsurance',
  'oldAgeBenefit',
  'unregisteredEmployer',
  'otherEmployer',
] as const;

export type EmploymentInsuranceExemption =
  (typeof EMPLOYMENT_INSURANCE_EXEMPTIONS)[number];

export const LABOR_INSURANCE_EXEMPTIONS = ['oldAgeBenefit'] as const;

export type LaborInsuranceExemption =
  (typeof LABOR_INSURANCE_EXEMPTIONS)[number];

export const HEALTH_INSURANCE_EXEMPTIONS = [
  'shortTermOriginalCoverage',
  'otherEmployer',
] as const;

export type HealthInsuranceExemption =
  (typeof HEALTH_INSURANCE_EXEMPTIONS)[number];

export const HEALTH_SUPPLEMENT_EXEMPTIONS = [
  'secondCategory',
  'fifthCategory',
  'ineligible',
] as const;

export type HealthSupplementExemption =
  (typeof HEALTH_SUPPLEMENT_EXEMPTIONS)[number];

export const PAYROLL_TAX_METHODS = ['resident5', 'table'] as const;

export type PayrollTaxMethod = (typeof PAYROLL_TAX_METHODS)[number];

export interface TaiwanInsurance {
  laborCoverage: 'both' | 'labor' | 'employment' | 'none';
  laborInsuranceExemption?: LaborInsuranceExemption;
  employmentInsuranceExemption?: EmploymentInsuranceExemption;
  healthInsuranceExemption?: HealthInsuranceExemption;
  healthSupplementExemption?: HealthSupplementExemption;
  laborLadder?: 'general' | 'partTime';
  laborBasis: number;
  occupationalBasis: number;
  healthBasis: number;
  healthDependents: number;
  pensionBasis: number;
  voluntaryPercent: number;
  employerPercent: number;
  taxMethod: PayrollTaxMethod;
  withholdingDependents: number;
  voluntaryHealthInsurance?: boolean;
}

export interface WithholdingTable {
  year: number;
  exemption: number;
  standardDeduction: number;
  salaryDeduction: number;
  brackets: { upTo: number | null; rateBp: number }[];
  retirementExemptPerYear: number;
  retirementHalfTaxablePerYear: number;
}

export interface OccupationalIndustryRate {
  code: string;
  category: string;
  industry: string;
  rateMicros: number;
}

export type YearlyConfirmedRule = 'employmentInsuredWageCap' | 'healthRates';

export interface TaiwanRuleSet {
  laborPercentBp: number;
  employmentPercentBp: number;
  healthPercentBp: number;
  laborEmployeeShareBp: number;
  laborEmployerShareBp: number;
  healthEmployeeShareBp: number;
  healthEmployerShareBp: number;
  healthAverageDependentsBp: number;
  commutingAccidentRateMicros: number;
  wageGuaranteeRateMicros: number;
  withholdingRateBp: number;
  withholdingExemptTaxCents: string;
  withholdingTable: WithholdingTable;
  healthSupplementRateBp: number;
  laborGrades: number[];
  partTimeLaborGrades: number[];
  employmentInsuredWageCap?: number;
  confirmedYears?: Partial<Record<YearlyConfirmedRule, number>>;
  occupationalGrades: number[];
  pensionGrades: number[];
  healthGrades: number[];
  minimumMonthlyWageCents: string;
  minimumHourlyWageCents: string;
  occupationalIndustryRates?: OccupationalIndustryRate[];
}

export interface PayrollTerms {
  insurance?: TaiwanInsurance;
  monthlyProration?: 'thirtyDays' | 'calendarDays';
  salaryType: 'monthly' | 'hourly';
  salaryCents: string;
  allowanceCents: string;
  attendanceBonusCents?: string;
  mealAllowanceCents?: string;
  otherDeductionCents: string;
  sourceNote: string;
}

export interface PayrollLine {
  code: PayrollLineCode;
  amountCents: string;
  seconds?: number;
  name?: string;
}

export interface PayrollSnapshot {
  terms: PayrollTerms;
  ruleVersion: string;
  lines: PayrollLine[];
  grossCents: string;
  deductionCents: string;
  netCents: string;
  employerPensionCents: string;
  employerCosts?: { code: PayrollEmployerCostCode; amountCents: string }[];
  workedSeconds: number;
  blockers: PayrollBlocker[];
  violations?: PayrollViolation[];
  sourceFingerprint: string;
  retirementIncomeCents?: string;
  nonResident?: boolean;
  paidOn?: string;
  annualLeaveSettlements?: {
    startsAt: string;
    endsAt: string;
    unusedMinutes: number;
    amountCents: string;
  }[];
}

export interface PayrollRuleSource {
  label: string;
  url: string;
  confirms?: 'minimumHourlyWageCents';
}

export const payrollRuleSet = pgTable(
  'payroll_rule_set',
  {
    id: text('id').primaryKey(),
    jurisdiction: text('jurisdiction').notNull().default('TW'),
    effectiveFrom: text('effective_from').notNull(),
    ruleVersion: text('rule_version').notNull(),
    rules: jsonb('rules').$type<TaiwanRuleSet>().notNull(),
    origin: text('origin').notNull(),
    sources: jsonb('sources').$type<PayrollRuleSource[]>().notNull(),
    ratesCarriedFrom: text('rates_carried_from'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    unconfirmed: jsonb('unconfirmed')
      .$type<(keyof TaiwanRuleSet)[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('payroll_rule_set_period_uidx').on(
      t.jurisdiction,
      t.effectiveFrom,
    ),
  ],
).enableRLS();

export const payrollTerms = pgTable(
  'payroll_terms',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    effectiveFrom: timestamp('effective_from', {
      withTimezone: true,
    }).notNull(),
    version: integer('version').notNull(),
    terms: jsonb('terms').$type<PayrollTerms>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('payroll_terms_employee_effective_uidx').on(
      t.employeeId,
      t.effectiveFrom,
      t.version,
    ),
  ],
).enableRLS();

export const payrollStatement = pgTable(
  'payroll_statement',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    employeeName: text('employee_name').notNull(),
    month: text('month').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status')
      .$type<'draft' | 'reviewed' | 'published'>()
      .notNull()
      .default('draft'),
    snapshot: jsonb('snapshot').$type<PayrollSnapshot>().notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    paidOn: text('paid_on'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'payroll_statement_published_paid_on',
      sql`${t.status} <> 'published' OR ${t.paidOn} IS NOT NULL`,
    ),
    index('payroll_statement_paid_on_idx').on(t.organizationId, t.paidOn),
    uniqueIndex('payroll_statement_retry_uidx').on(
      t.organizationId,
      t.idempotencyKey,
    ),
    uniqueIndex('payroll_statement_month_uidx').on(t.employeeId, t.month),
  ],
).enableRLS();

export const payrollEarningType = pgTable(
  'payroll_earning_type',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category').$type<PayrollEarningCategory>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('payroll_earning_type_name_uidx').on(t.organizationId, t.name),
  ],
).enableRLS();

export const payrollEarning = pgTable(
  'payroll_earning',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    month: text('month').notNull(),
    earningTypeId: text('earning_type_id')
      .notNull()
      .references(() => payrollEarningType.id, { onDelete: 'restrict' }),
    amountCents: text('amount_cents').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('payroll_earning_employee_month_idx').on(t.employeeId, t.month),
    index('payroll_earning_earning_type_idx').on(t.earningTypeId),
  ],
).enableRLS();

export const payrollWithholdingUnit = pgTable('payroll_withholding_unit', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  businessNumber: text('business_number').notNull(),
  taxOfficeCode: text('tax_office_code').notNull(),
  taxRegistrationNumber: text('tax_registration_number').notNull(),
  name: text('name').notNull(),
  address: text('address').notNull(),
  agentName: text('agent_name').notNull(),
  representativeName: text('representative_name').notNull(),
  contactName: text('contact_name').notNull(),
  contactPhone: text('contact_phone').notNull(),
  contactEmail: text('contact_email').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
}).enableRLS();

export const payrollTaxIdentity = pgTable('payroll_tax_identity', {
  employeeId: text('employee_id')
    .primaryKey()
    .references(() => attendanceEmployee.id),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organization.id, { onDelete: 'restrict' }),
  encryptedTaxId: text('encrypted_tax_id').notNull(),
  encryptedAddress: text('encrypted_address').notNull(),
  residenceCountryCode: text('residence_country_code'),
  encryptedForeignTaxId: text('encrypted_foreign_tax_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
}).enableRLS();

export const payrollCertificateRequest = pgTable(
  'payroll_certificate_request',
  {
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    year: integer('year').notNull(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    requestedAt: timestamp('requested_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.employeeId, t.year] })],
).enableRLS();
