import { workPermitRequired } from '../attendance/attendance-rules.js';
import type { AttendanceLegalStatus } from '../db/schema/attendance.js';
import type {
  TaiwanInsurance,
  TaiwanRuleSet,
  WithholdingTable,
} from '../db/schema/payroll.js';

const MINIMUM_EMPLOYER_PENSION_PERCENT = 6;

const HEALTH_INSURANCE_WEEKLY_MINUTES = 12 * 60;

export const LABOR_INSURANCE_MANDATORY_HEADCOUNT = 5;

const MINIMUM_INSURABLE_AGE = 15;

const MAXIMUM_INSURABLE_AGE = 65;

// 就保法 §5 自 116 年 1 月 1 日起取消 65 歲上限，之前的月份仍適用；勞保條例 §6 的上限不變
// https://law.moj.gov.tw/LawClass/LawAll.aspx?PCode=N0050021
const EMPLOYMENT_INSURANCE_AGE_CAP_REMOVED_FROM = '2027-01';

const laborInsurableAge = (age: number | null) =>
  age === null ||
  (age >= MINIMUM_INSURABLE_AGE && age <= MAXIMUM_INSURABLE_AGE);

const employmentInsurableAge = (age: number | null, month: string) =>
  month >= EMPLOYMENT_INSURANCE_AGE_CAP_REMOVED_FROM
    ? age === null || age >= MINIMUM_INSURABLE_AGE
    : laborInsurableAge(age);

const employmentInsuranceEligible = (legalStatus: AttendanceLegalStatus) =>
  legalStatus === 'national' || legalStatus === 'spouse';

export const pensionApplicable = (legalStatus: AttendanceLegalStatus) =>
  legalStatus !== 'foreignStudent' && legalStatus !== 'otherForeigner';

export const foreignTaxIdentityRequired = (
  legalStatus: AttendanceLegalStatus,
) => legalStatus !== 'national';

export const legalStatusObligations = (legalStatus: AttendanceLegalStatus) => ({
  employmentInsuranceEligible: employmentInsuranceEligible(legalStatus),
  foreignTaxIdentityRequired: foreignTaxIdentityRequired(legalStatus),
  pensionApplicable: pensionApplicable(legalStatus),
  workPermitRequired: workPermitRequired(legalStatus),
});

export const insuranceViolations = (
  insurance: TaiwanInsurance,
  {
    age,
    laborInsuranceMandatory,
    legalStatus,
    month,
    weeklyMinutes,
    worksEveryBusinessDay = false,
  }: {
    age: number | null;
    laborInsuranceMandatory: boolean;
    legalStatus: AttendanceLegalStatus;
    month: string;
    weeklyMinutes: number;
    worksEveryBusinessDay?: boolean;
  },
) => {
  const violations: (
    | 'employmentInsuranceExemptionInvalid'
    | 'employmentInsuranceIneligible'
    | 'employmentInsuranceRequired'
    | 'healthInsuranceExemptionInvalid'
    | 'healthInsuranceRequired'
    | 'healthSupplementExemptionInvalid'
    | 'laborInsuranceExemptionInvalid'
    | 'laborInsuranceRequired'
    | 'pensionIneligible'
    | 'pensionRequired'
  )[] = [];
  const laborCovered = ['both', 'labor'].includes(insurance.laborCoverage);
  if (insurance.laborInsuranceExemption && laborCovered)
    violations.push('laborInsuranceExemptionInvalid');
  if (
    laborInsuranceMandatory &&
    laborInsurableAge(age) &&
    !laborCovered &&
    !insurance.laborInsuranceExemption
  )
    violations.push('laborInsuranceRequired');
  const healthCovered = insurance.healthBasis > 0;
  if (insurance.healthInsuranceExemption && healthCovered)
    violations.push('healthInsuranceExemptionInvalid');
  if (insurance.healthSupplementExemption && healthCovered)
    violations.push('healthSupplementExemptionInvalid');
  if (
    (weeklyMinutes >= HEALTH_INSURANCE_WEEKLY_MINUTES ||
      worksEveryBusinessDay) &&
    !healthCovered &&
    !insurance.healthInsuranceExemption
  )
    violations.push('healthInsuranceRequired');
  const eligible =
    employmentInsuranceEligible(legalStatus) &&
    employmentInsurableAge(age, month);
  const covered = ['both', 'employment'].includes(insurance.laborCoverage);
  if (insurance.employmentInsuranceExemption && (covered || !eligible))
    violations.push('employmentInsuranceExemptionInvalid');
  if (eligible && !covered && !insurance.employmentInsuranceExemption)
    violations.push('employmentInsuranceRequired');
  if (!eligible && covered) violations.push('employmentInsuranceIneligible');
  if (!pensionApplicable(legalStatus)) {
    if (
      insurance.employerPercent > 0 ||
      insurance.voluntaryPercent > 0 ||
      insurance.pensionBasis > 0
    )
      violations.push('pensionIneligible');
  } else if (
    insurance.employerPercent < MINIMUM_EMPLOYER_PENSION_PERCENT ||
    insurance.pensionBasis <= 0
  )
    violations.push('pensionRequired');
  return violations;
};

const BP = 10000n;

const wholeDollars = (numerator: bigint, denominator: bigint) =>
  ((numerator + denominator / 2n) / denominator) * 100n;

export const insuranceGrade = (wage: number, grades: number[]) =>
  grades.find((grade) => grade >= wage) ?? grades[grades.length - 1];

export const laborGradesFor = (
  rules: TaiwanRuleSet,
  insurance: Pick<TaiwanInsurance, 'laborLadder'>,
) =>
  insurance.laborLadder === 'partTime'
    ? rules.partTimeLaborGrades
    : rules.laborGrades;

// https://laws.gov.taipei/law/LawSearch/LawExport/FL023221?type=1&chapterno=3
export const employmentBasis = (
  rules: TaiwanRuleSet,
  {
    laborBasis,
    occupationalBasis,
  }: Pick<TaiwanInsurance, 'laborBasis' | 'occupationalBasis'>,
) =>
  laborBasis < rules.laborGrades[rules.laborGrades.length - 1]
    ? laborBasis
    : Math.max(
        laborBasis,
        Math.min(occupationalBasis, rules.employmentInsuredWageCap ?? 0),
      );

export interface TaiwanInsuranceInput extends Pick<
  TaiwanInsurance,
  | 'laborInsuranceExemption'
  | 'healthInsuranceExemption'
  | 'employmentInsuranceExemption'
  | 'healthSupplementExemption'
  | 'healthDependents'
  | 'voluntaryPercent'
  | 'employerPercent'
  | 'taxMethod'
  | 'withholdingDependents'
> {
  voluntaryHealthInsurance: boolean;
}

export const deriveInsurance = (
  rules: TaiwanRuleSet,
  input: TaiwanInsuranceInput,
  {
    age,
    fullTime,
    laborInsuranceMandatory,
    legalStatus,
    month,
    referenceWage,
    weeklyMinutes,
    worksEveryBusinessDay,
  }: {
    age: number | null;
    fullTime: boolean;
    laborInsuranceMandatory: boolean;
    legalStatus: AttendanceLegalStatus;
    month: string;
    referenceWage: number;
    weeklyMinutes: number;
    worksEveryBusinessDay: boolean;
  },
): TaiwanInsurance => {
  const labor =
    laborInsurableAge(age) &&
    !input.laborInsuranceExemption &&
    laborInsuranceMandatory;
  const health =
    !input.healthInsuranceExemption &&
    (weeklyMinutes >= HEALTH_INSURANCE_WEEKLY_MINUTES ||
      worksEveryBusinessDay ||
      input.voluntaryHealthInsurance);
  const employmentEligible =
    employmentInsurableAge(age, month) &&
    employmentInsuranceEligible(legalStatus);
  // 勞保條例 §58 VI 已領勞保老年給付不得再加勞保，就保法 §5 II 同樣排除
  const employmentInsuranceExemption = employmentEligible
    ? (input.employmentInsuranceExemption ??
      (input.laborInsuranceExemption === 'oldAgeBenefit'
        ? 'oldAgeBenefit'
        : undefined))
    : undefined;
  const employment = employmentEligible && !employmentInsuranceExemption;
  const laborLadder = fullTime ? 'general' : 'partTime';
  const pension = pensionApplicable(legalStatus);

  return {
    ...input,
    employmentInsuranceExemption,
    healthSupplementExemption: health
      ? undefined
      : input.healthSupplementExemption,
    laborCoverage:
      labor && employment
        ? 'both'
        : labor
          ? 'labor'
          : employment
            ? 'employment'
            : 'none',
    laborLadder,
    laborBasis:
      labor || employment
        ? insuranceGrade(referenceWage, laborGradesFor(rules, { laborLadder }))
        : 0,
    occupationalBasis: insuranceGrade(referenceWage, rules.occupationalGrades),
    healthBasis: health ? insuranceGrade(referenceWage, rules.healthGrades) : 0,
    pensionBasis: pension
      ? insuranceGrade(referenceWage, rules.pensionGrades)
      : 0,
    employerPercent: pension ? input.employerPercent : 0,
    voluntaryPercent: pension ? input.voluntaryPercent : 0,
  };
};

export const currentGrade = (basis: number, grades: number[]) =>
  basis <= 0 || insuranceGrade(basis, grades) === basis;

const MICROS = 1000000n;

export function employerCosts(
  rules: TaiwanRuleSet,
  insurance: TaiwanInsurance,
  {
    contributionDays,
    healthCharged,
    occupationalAccidentRateMicros,
  }: {
    contributionDays: number;
    healthCharged: boolean;
    occupationalAccidentRateMicros: number;
  },
) {
  const days = BigInt(contributionDays);
  const laborBasis = BigInt(insurance.laborBasis);
  const laborCovered = ['both', 'labor'].includes(insurance.laborCoverage);
  const employmentCovered = ['both', 'employment'].includes(
    insurance.laborCoverage,
  );
  const laborShare = BigInt(rules.laborEmployerShareBp) * days;
  return [
    {
      code: 'laborInsurance' as const,
      amountCents: laborCovered
        ? wholeDollars(
            laborBasis * BigInt(rules.laborPercentBp) * laborShare,
            BP * BP * 30n,
          )
        : 0n,
    },
    {
      code: 'employmentInsurance' as const,
      amountCents: employmentCovered
        ? wholeDollars(
            BigInt(employmentBasis(rules, insurance)) *
              BigInt(rules.employmentPercentBp) *
              laborShare,
            BP * BP * 30n,
          )
        : 0n,
    },
    {
      code: 'healthInsurance' as const,
      amountCents: healthCharged
        ? wholeDollars(
            BigInt(insurance.healthBasis) *
              BigInt(rules.healthPercentBp) *
              BigInt(rules.healthEmployerShareBp) *
              (BP + BigInt(rules.healthAverageDependentsBp)),
            BP * BP * BP,
          )
        : 0n,
    },
    {
      code: 'occupationalAccident' as const,
      amountCents: wholeDollars(
        BigInt(insurance.occupationalBasis) *
          BigInt(
            occupationalAccidentRateMicros + rules.commutingAccidentRateMicros,
          ) *
          days,
        MICROS * 30n,
      ),
    },
    {
      code: 'wageGuarantee' as const,
      amountCents: laborCovered
        ? wholeDollars(
            laborBasis * BigInt(rules.wageGuaranteeRateMicros) * days,
            MICROS * 30n,
          )
        : 0n,
    },
  ].map(({ amountCents, code }) => ({
    code,
    amountCents: amountCents.toString(),
  }));
}

const NON_RESIDENT_REDUCED_RATE_BP = 600n;

const NON_RESIDENT_RATE_BP = 1800n;

const HEALTH_SUPPLEMENT_CAP_CENTS = 1000000000n;

// 健保法 §31 I 1：獎金全年累計超過當月投保金額 4 倍的部分才計收補充保費
const BONUS_SUPPLEMENT_MULTIPLE = 4n;

// 財政部 112 年起：按月定額發給的伙食費每人每月 3,000 元內免計入薪資所得
export const MEAL_ALLOWANCE_EXEMPT_CENTS = 300000n;

const WITHHOLDING_TABLE_STEP_CENTS = 50000n;

const WITHHOLDING_TABLE_MAX_CENTS = 50000000n;

const WITHHOLDING_TABLE_MAX_DEPENDENTS = 11;

const annualTax = (taxable: bigint, table: WithholdingTable) => {
  let tax = 0n;
  let floor = 0n;
  for (const { upTo, rateBp } of table.brackets) {
    const ceiling = upTo === null ? taxable : BigInt(upTo) * 100n;
    if (taxable > floor)
      tax += ((taxable < ceiling ? taxable : ceiling) - floor) * BigInt(rateBp);
    floor = ceiling;
  }
  return tax / BP;
};

export function tableWithholding(
  table: WithholdingTable,
  monthlyCents: bigint,
  dependents: number,
) {
  const tabulated =
    monthlyCents <= WITHHOLDING_TABLE_MAX_CENTS &&
    dependents <= WITHHOLDING_TABLE_MAX_DEPENDENTS;
  // 表列區間一律以下限計算並捨去至十元，才會和財政部公告的扣繳稅額表逐格相同
  const salary = tabulated
    ? monthlyCents <= 0n
      ? 0n
      : ((monthlyCents - 1n) / WITHHOLDING_TABLE_STEP_CENTS) *
          WITHHOLDING_TABLE_STEP_CENTS +
        100n
    : monthlyCents;
  const deductions =
    BigInt(table.exemption * (1 + dependents) + table.standardDeduction) *
      100n +
    (salary * 12n < BigInt(table.salaryDeduction) * 100n
      ? salary * 12n
      : BigInt(table.salaryDeduction) * 100n);
  const taxable = salary * 12n - deductions;
  if (taxable <= 0n) return 0n;
  const monthly = annualTax(taxable, table) / 12n;
  return tabulated ? (monthly / 1000n) * 1000n : (monthly / 100n) * 100n;
}

// 薪資所得扣繳辦法 §7 II 1：非每月給付之薪資未達稅額表無配偶及受扶養親屬者之起扣點免扣
function withholdingThresholdCents(
  table: WithholdingTable,
  exemptTaxCents: bigint,
) {
  for (
    let lower = 100n;
    lower <= WITHHOLDING_TABLE_MAX_CENTS;
    lower += WITHHOLDING_TABLE_STEP_CENTS
  )
    if (tableWithholding(table, lower, 0) > exemptTaxCents) return lower;
  return WITHHOLDING_TABLE_MAX_CENTS;
}

export interface TaiwanDeductions {
  laborInsuranceCents: string;
  healthInsuranceCents: string;
  healthSupplementCents: string;
  voluntaryPensionCents: string;
  employerPensionCents: string;
  withholdingCents: string;
}

const NO_DEDUCTIONS: TaiwanDeductions = {
  laborInsuranceCents: '0',
  healthInsuranceCents: '0',
  healthSupplementCents: '0',
  voluntaryPensionCents: '0',
  employerPensionCents: '0',
  withholdingCents: '0',
};

export function taiwanDeductions(
  rules: TaiwanRuleSet,
  insurance: TaiwanInsurance | undefined,
  taxableCents: bigint,
  {
    coverageDays = 30,
    healthCharged = true,
    contributionDays = coverageDays,
    nonResident = false,
    bonusCents = 0n,
    bonusYearToDateCents = 0n,
  }: {
    coverageDays?: number;
    healthCharged?: boolean;
    contributionDays?: number;
    nonResident?: boolean;
    bonusCents?: bigint;
    bonusYearToDateCents?: bigint;
  } = {},
): TaiwanDeductions {
  if (!insurance) return NO_DEDUCTIONS;
  const laborBasis = BigInt(insurance.laborBasis);
  const laborShare = BigInt(rules.laborEmployeeShareBp) * BigInt(coverageDays);
  const labor = ['both', 'labor'].includes(insurance.laborCoverage)
    ? wholeDollars(
        laborBasis * BigInt(rules.laborPercentBp) * laborShare,
        BP * BP * 30n,
      )
    : 0n;
  const employment = ['both', 'employment'].includes(insurance.laborCoverage)
    ? wholeDollars(
        BigInt(employmentBasis(rules, insurance)) *
          BigInt(rules.employmentPercentBp) *
          laborShare,
        BP * BP * 30n,
      )
    : 0n;
  const health =
    wholeDollars(
      BigInt(insurance.healthBasis) *
        BigInt(rules.healthPercentBp) *
        BigInt(rules.healthEmployeeShareBp),
      BP * BP,
    ) * BigInt(healthCharged ? 1 + Math.min(insurance.healthDependents, 3) : 0);
  const voluntary = wholeDollars(
    BigInt(insurance.pensionBasis) *
      BigInt(insurance.voluntaryPercent) *
      BigInt(contributionDays),
    100n * 30n,
  );
  const employer = wholeDollars(
    BigInt(insurance.pensionBasis) *
      BigInt(insurance.employerPercent) *
      BigInt(contributionDays),
    100n * 30n,
  );
  const taxable = taxableCents > voluntary ? taxableCents - voluntary : 0n;
  const taxableWithBonus = taxable + bonusCents;
  const supplementBase =
    taxableWithBonus < HEALTH_SUPPLEMENT_CAP_CENTS
      ? taxableWithBonus
      : HEALTH_SUPPLEMENT_CAP_CENTS;
  const bonusThreshold =
    BigInt(insurance.healthBasis) * 100n * BONUS_SUPPLEMENT_MULTIPLE;
  const bonusOverThreshold = bonusYearToDateCents + bonusCents - bonusThreshold;
  const bonusSupplementBase =
    bonusOverThreshold <= 0n
      ? 0n
      : [bonusCents, bonusOverThreshold, HEALTH_SUPPLEMENT_CAP_CENTS].reduce(
          (min, value) => (value < min ? value : min),
        );
  const supplement =
    insurance.healthBasis === 0
      ? !insurance.healthSupplementExemption &&
        taxableWithBonus >= BigInt(rules.minimumMonthlyWageCents)
        ? wholeDollars(
            supplementBase * BigInt(rules.healthSupplementRateBp),
            BP * 100n,
          )
        : 0n
      : wholeDollars(
          bonusSupplementBase * BigInt(rules.healthSupplementRateBp),
          BP * 100n,
        );
  const exemptTax = BigInt(rules.withholdingExemptTaxCents);
  const tableTax = () => {
    const tax = tableWithholding(
      rules.withholdingTable,
      taxable,
      insurance.withholdingDependents,
    );
    return tax <= exemptTax ? 0n : tax;
  };
  const bonusTax =
    bonusCents >= withholdingThresholdCents(rules.withholdingTable, exemptTax)
      ? wholeDollars(bonusCents * BigInt(rules.withholdingRateBp), BP * 100n)
      : 0n;
  const tax = nonResident
    ? wholeDollars(
        taxableWithBonus *
          (taxableWithBonus * 2n <= BigInt(rules.minimumMonthlyWageCents) * 3n
            ? NON_RESIDENT_REDUCED_RATE_BP
            : NON_RESIDENT_RATE_BP),
        BP * 100n,
      )
    : insurance.taxMethod === 'table'
      ? tableTax()
      : taxable * BigInt(rules.withholdingRateBp) <= exemptTax * BP
        ? 0n
        : wholeDollars(taxable * BigInt(rules.withholdingRateBp), BP * 100n);
  return {
    laborInsuranceCents: (labor + employment).toString(),
    healthInsuranceCents: health.toString(),
    healthSupplementCents: supplement.toString(),
    voluntaryPensionCents: voluntary.toString(),
    employerPensionCents: employer.toString(),
    withholdingCents: (nonResident ? tax : tax + bonusTax).toString(),
  };
}
