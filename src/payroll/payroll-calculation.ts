import { MAX_MONTHLY_OVERTIME_SECONDS } from '../attendance/attendance-rules.js';
import { platformMonthStart } from '../common/constants/timezone.js';
import {
  PAYROLL_DEDUCTION_LINE_CODES,
  PAYROLL_EARNING_LINE_CODES,
  type PayrollBlocker,
  type PayrollEarningCategory,
  type PayrollLine,
  type PayrollLineCode,
  type PayrollTerms,
  type PayrollViolation,
  type TaiwanRuleSet,
} from '../db/schema/payroll.js';

import {
  employerCosts,
  MEAL_ALLOWANCE_EXEMPT_CENTS,
  taiwanDeductions,
} from './taiwan-rules.js';

const ATTENDANCE_BONUS_BASIS_SECONDS = 30 * 8 * 3600;

interface PayrollWorkDay {
  seconds: number;
  dayKind: string;
  scheduledSeconds?: number;
  scheduledOffsetSeconds?: number;
  paidLeaveSeconds?: number;
  parentalScheduledSeconds?: number;
  offsetSeconds?: number;
  totalSeconds?: number;
  dayOffSick?: {
    seconds: number;
    offsetSeconds: number;
    paidSeconds: number;
    shiftSeconds: number;
  };
}

export const roundRatio = (numerator: bigint, denominator: bigint) =>
  (numerator + denominator / 2n) / denominator;

export interface Ratio {
  numerator: bigint;
  denominator: bigint;
}

export const ratio = (numerator: bigint, denominator = 1n): Ratio => ({
  numerator,
  denominator,
});

export const addRatios = (...ratios: Ratio[]) =>
  ratios.reduce(
    (sum, item) =>
      ratio(
        sum.numerator * item.denominator + item.numerator * sum.denominator,
        sum.denominator * item.denominator,
      ),
    ratio(0n),
  );

const negateRatio = ({ numerator, denominator }: Ratio) =>
  ratio(-numerator, denominator);

const roundCents = ({ numerator, denominator }: Ratio) =>
  roundRatio(numerator, denominator);

const ceilDollars = ({ numerator, denominator }: Ratio) => {
  const scaled = denominator * 100n;
  const quotient = numerator / scaled;
  return (quotient * scaled < numerator ? quotient + 1n : quotient) * 100n;
};

export const recurringAllowanceCents = (
  terms: Pick<
    PayrollTerms,
    'allowanceCents' | 'attendanceBonusCents' | 'mealAllowanceCents'
  >,
) =>
  BigInt(terms.allowanceCents) +
  BigInt(terms.attendanceBonusCents ?? '0') +
  BigInt(terms.mealAllowanceCents ?? '0');

export function hourlyRate(
  terms: PayrollTerms,
  normalSeconds: number,
  extraMonthlyCents = 0n,
) {
  const salary = BigInt(terms.salaryCents);
  const allowance = recurringAllowanceCents(terms) + extraMonthlyCents;
  if (terms.salaryType === 'monthly')
    return { numerator: salary + allowance, denominator: 240n };
  if (allowance === 0n || normalSeconds <= 0)
    return { numerator: salary, denominator: 1n };
  const seconds = BigInt(normalSeconds);
  return {
    numerator: salary * seconds + allowance * 3600n,
    denominator: seconds,
  };
}

// https://www.mol.gov.tw/1607/28690/2282/2284/2290/7163/post
const dayOffSickPremiumSeconds = (
  { dayKind, dayOffSick, seconds, totalSeconds }: PayrollWorkDay,
  salaryType: PayrollTerms['salaryType'],
): Ratio => {
  if (!dayOffSick?.seconds) return ratio(0n);
  const worked = totalSeconds ?? seconds;
  const from = worked + dayOffSick.offsetSeconds;
  const band = (start: number, end: number) =>
    BigInt(
      Math.max(
        0,
        Math.min(from + dayOffSick.seconds, end) - Math.max(from, start),
      ),
    );
  const paid = (premium: Ratio) =>
    ratio(
      premium.numerator * BigInt(Math.round(dayOffSick.paidSeconds)),
      premium.denominator * BigInt(dayOffSick.seconds),
    );
  if (dayKind === 'restDay')
    return paid(
      ratio(band(0, 2 * 3600) * 4n + band(2 * 3600, 12 * 3600) * 5n, 3n),
    );
  const overtime =
    dayKind === 'regularLeave'
      ? ratio(band(8 * 3600, 12 * 3600) * 2n)
      : ratio(
          band(8 * 3600, 10 * 3600) * 4n + band(10 * 3600, 12 * 3600) * 5n,
          3n,
        );
  if (worked > 0) return paid(overtime);
  const normalDay = Math.min(dayOffSick.shiftSeconds, 8 * 3600);
  return paid(
    addRatios(
      overtime,
      salaryType === 'monthly'
        ? ratio(band(0, 8 * 3600) * 8n * 3600n, BigInt(normalDay))
        : ratio(band(0, 8 * 3600)),
    ),
  );
};

export function calculatePayroll(
  rules: TaiwanRuleSet,
  terms: PayrollTerms,
  days: PayrollWorkDay[],
  leaveDeductionSeconds: number,
  fraction: {
    numerator: number;
    denominator: number;
    coverageDays?: number;
    healthCharged?: boolean;
    contributionDays?: number;
    employerHealthCharged?: boolean;
    nonResident?: boolean;
    occupationalAccidentRateMicros?: number | null;
    annualLeavePayouts?: { minutes: number; terms: PayrollTerms }[];
    severance?: {
      severancePayCents: string;
      noticePayCents: string;
      retirementWithholdingCents: string;
    };
    calendarLeaveDeductionCents?: string;
    calendarLeavePayCents?: string;
    injuryCompensationCents?: string;
    monthlyOvertimeLimitSeconds?: number;
    absenceSeconds?: number;
    childcareReductionSeconds?: number;
    attendanceDeductibleSeconds?: number;
    earnings?: {
      name: string;
      category: PayrollEarningCategory;
      amountCents: string;
    }[];
    bonusYearToDateCents?: string;
  } = { numerator: 1, denominator: 1 },
) {
  const salary = BigInt(terms.salaryCents);
  const allowance = BigInt(terms.allowanceCents);
  const earnings = fraction.earnings ?? [];
  const earningTotal = (category: PayrollEarningCategory) =>
    earnings
      .filter((earning) => earning.category === category)
      .reduce((sum, earning) => sum + BigInt(earning.amountCents), 0n);
  const otherWage = earningTotal('wage');
  const bonus = earningTotal('bonus');
  const lines: PayrollLine[] = [];
  const blockers: PayrollBlocker[] = [];
  const violations: PayrollViolation[] = [];
  if (
    (terms.salaryType === 'monthly' ? salary + allowance : salary) <
    BigInt(
      terms.salaryType === 'monthly'
        ? rules.minimumMonthlyWageCents
        : rules.minimumHourlyWageCents,
    )
  )
    blockers.push('belowMinimumWage');
  let regularSeconds = 0,
    overtimeFirst = 0,
    overtimeSecond = 0,
    holidaySeconds = 0,
    emergencySeconds = 0,
    restOvertime = 0,
    ordinaryOvertime = 0,
    paidLeaveSeconds = 0;
  for (const day of days) {
    if (
      day.dayKind !== 'regularLeave' &&
      (day.totalSeconds ?? day.seconds) > 12 * 3600
    )
      violations.push('dailyHoursExceeded');
    paidLeaveSeconds += day.paidLeaveSeconds ?? 0;
    const offset = day.offsetSeconds ?? 0;
    const band = (from: number, to: number) =>
      Math.max(0, Math.min(offset + day.seconds, to) - Math.max(offset, from));
    if (day.dayKind === 'restDay') {
      overtimeFirst += band(0, 2 * 3600);
      overtimeSecond += band(2 * 3600, 12 * 3600);
      restOvertime += day.seconds;
      continue;
    }
    if (day.dayKind === 'holiday' || day.dayKind === 'regularLeave') {
      if (terms.salaryType === 'monthly') {
        if (day.seconds > 0) {
          const total = day.totalSeconds ?? day.seconds;
          holidaySeconds +=
            Math.round((8 * 3600 * (offset + day.seconds)) / total) -
            Math.round((8 * 3600 * offset) / total);
        }
      } else {
        const scheduledOffset = day.scheduledOffsetSeconds ?? 0;
        const scheduledTo = Math.min(
          scheduledOffset + (day.scheduledSeconds ?? 0),
          8 * 3600,
        );
        const scheduledFrom = Math.min(scheduledOffset, 8 * 3600);
        regularSeconds += Math.max(
          0,
          scheduledTo - scheduledFrom - (day.parentalScheduledSeconds ?? 0),
        );
        if ((day.totalSeconds ?? day.seconds) > 0)
          holidaySeconds +=
            Math.max(scheduledTo, Math.min(offset + day.seconds, 8 * 3600)) -
            Math.max(scheduledFrom, Math.min(offset, 8 * 3600));
      }
    } else if (day.dayKind === 'workday') {
      regularSeconds += band(0, 8 * 3600);
    } else blockers.push('unsupportedDayKind');
    if (day.dayKind === 'regularLeave') {
      emergencySeconds += band(8 * 3600, Infinity);
      continue;
    }
    ordinaryOvertime += band(8 * 3600, Infinity);
    overtimeFirst += band(8 * 3600, 10 * 3600);
    overtimeSecond += band(10 * 3600, 12 * 3600);
  }
  const normalSeconds =
    regularSeconds + paidLeaveSeconds ||
    days.reduce((sum, day) => sum + day.seconds, 0);
  const { numerator: hourlyNumerator, denominator: hourlyDenominator } =
    hourlyRate(terms, normalSeconds, otherWage);
  if (
    ordinaryOvertime + restOvertime >
    (fraction.monthlyOvertimeLimitSeconds ?? MAX_MONTHLY_OVERTIME_SECONDS)
  )
    violations.push('monthlyOvertimeExceeded');
  const exactRegular =
    terms.salaryType === 'monthly'
      ? ratio(salary * BigInt(fraction.numerator), BigInt(fraction.denominator))
      : ratio(salary * BigInt(regularSeconds + paidLeaveSeconds), 3600n);
  const exactAllowance = ratio(
    allowance * BigInt(fraction.numerator),
    BigInt(fraction.denominator),
  );
  const attendanceDeductibleSeconds = Math.min(
    fraction.attendanceDeductibleSeconds ?? 0,
    ATTENDANCE_BONUS_BASIS_SECONDS,
  );
  const exactAttendanceBonus = ratio(
    BigInt(terms.attendanceBonusCents ?? '0') *
      BigInt(fraction.numerator) *
      BigInt(ATTENDANCE_BONUS_BASIS_SECONDS - attendanceDeductibleSeconds),
    BigInt(fraction.denominator) * BigInt(ATTENDANCE_BONUS_BASIS_SECONDS),
  );
  const exactMealAllowance = ratio(
    BigInt(terms.mealAllowanceCents ?? '0') * BigInt(fraction.numerator),
    BigInt(fraction.denominator),
  );
  const exactOvertime = ratio(
    hourlyNumerator *
      (BigInt(overtimeFirst) * 4n +
        BigInt(overtimeSecond) * 5n +
        BigInt(emergencySeconds) * 6n),
    hourlyDenominator * 3600n * 3n,
  );
  const exactHolidayPay = ratio(
    hourlyNumerator * BigInt(holidaySeconds),
    hourlyDenominator * 3600n,
  );
  const sickPremium = addRatios(
    ...days.map((day) => dayOffSickPremiumSeconds(day, terms.salaryType)),
  );
  const exactDayOffSickPay = ratio(
    hourlyNumerator * sickPremium.numerator,
    hourlyDenominator * sickPremium.denominator * 3600n,
  );
  const exactLeaveDeduction = addRatios(
    ratio(BigInt(fraction.calendarLeaveDeductionCents ?? '0')),
    ratio(
      terms.salaryType === 'monthly'
        ? hourlyNumerator * BigInt(leaveDeductionSeconds)
        : 0n,
      hourlyDenominator * 3600n,
    ),
  );
  const absenceSeconds =
    terms.salaryType === 'monthly' ? (fraction.absenceSeconds ?? 0) : 0;
  const exactAbsenceDeduction = ratio(
    hourlyNumerator * BigInt(absenceSeconds),
    hourlyDenominator * 3600n,
  );
  const childcareReductionSeconds =
    terms.salaryType === 'monthly'
      ? (fraction.childcareReductionSeconds ?? 0)
      : 0;
  const exactChildcareReductionDeduction = ratio(
    hourlyNumerator * BigInt(childcareReductionSeconds),
    hourlyDenominator * 3600n,
  );
  const regular = roundCents(exactRegular);
  const paidAllowance = roundCents(exactAllowance);
  const attendanceBonus = roundCents(exactAttendanceBonus);
  const mealAllowance = roundCents(exactMealAllowance);
  const overtime = roundCents(exactOvertime);
  const holidayPay = roundCents(exactHolidayPay);
  const dayOffSickPay = roundCents(exactDayOffSickPay);
  const calendarLeavePay = BigInt(fraction.calendarLeavePayCents ?? '0');
  const injuryCompensation = BigInt(fraction.injuryCompensationCents ?? '0');
  const annualLeavePayouts = (fraction.annualLeavePayouts ?? []).map(
    (payout) => {
      const rate = hourlyRate(payout.terms, normalSeconds);
      return roundRatio(
        rate.numerator * BigInt(payout.minutes),
        rate.denominator * 60n,
      );
    },
  );
  const annualLeavePay = annualLeavePayouts.reduce(
    (sum, amount) => sum + amount,
    0n,
  );
  const leaveDeduction = roundCents(exactLeaveDeduction);
  const absenceDeduction = roundCents(exactAbsenceDeduction);
  const childcareReductionDeduction = roundCents(
    exactChildcareReductionDeduction,
  );
  lines.push(
    {
      code: 'basePay',
      amountCents: regular.toString(),
      seconds: regularSeconds,
    },
    {
      code: 'overtimePay',
      amountCents: overtime.toString(),
      seconds: overtimeFirst + overtimeSecond + emergencySeconds,
    },
    {
      code: 'holidayPay',
      amountCents: holidayPay.toString(),
      seconds: holidaySeconds,
    },
    {
      code: 'dayOffSickPay',
      amountCents: dayOffSickPay.toString(),
      seconds: days.reduce(
        (sum, day) => sum + (day.dayOffSick?.seconds ?? 0),
        0,
      ),
    },
    { code: 'allowance', amountCents: paidAllowance.toString() },
    {
      code: 'attendanceBonus',
      amountCents: attendanceBonus.toString(),
      seconds: attendanceDeductibleSeconds,
    },
    { code: 'mealAllowance', amountCents: mealAllowance.toString() },
    ...earnings.map(({ amountCents, category, name }) => ({
      code: category === 'wage' ? ('otherWage' as const) : ('bonus' as const),
      amountCents,
      name,
    })),
    { code: 'calendarLeavePay', amountCents: calendarLeavePay.toString() },
    {
      code: 'injuryCompensation',
      amountCents: injuryCompensation.toString(),
    },
    { code: 'annualLeavePay', amountCents: annualLeavePay.toString() },
    { code: 'leaveDeduction', amountCents: leaveDeduction.toString() },
    {
      code: 'absenceDeduction',
      amountCents: absenceDeduction.toString(),
      seconds: absenceSeconds,
    },
    {
      code: 'childcareReductionDeduction',
      amountCents: childcareReductionDeduction.toString(),
      seconds: childcareReductionSeconds,
    },
  );
  const resolved = taiwanDeductions(
    rules,
    terms.insurance,
    regular +
      paidAllowance +
      attendanceBonus +
      mealAllowance -
      (mealAllowance < MEAL_ALLOWANCE_EXEMPT_CENTS
        ? mealAllowance
        : MEAL_ALLOWANCE_EXEMPT_CENTS) +
      otherWage +
      annualLeavePay +
      dayOffSickPay +
      calendarLeavePay -
      leaveDeduction -
      absenceDeduction -
      childcareReductionDeduction,
    {
      coverageDays: fraction.coverageDays,
      healthCharged: fraction.healthCharged,
      contributionDays: fraction.contributionDays,
      nonResident: fraction.nonResident,
      bonusCents: bonus,
      bonusYearToDateCents: BigInt(fraction.bonusYearToDateCents ?? '0'),
    },
  );
  for (const code of [
    'laborInsurance',
    'healthInsurance',
    'healthSupplement',
    'voluntaryPension',
    'withholding',
  ] as const)
    lines.push({ code, amountCents: resolved[`${code}Cents`] });
  lines.push(
    {
      code: 'severancePay',
      amountCents: fraction.severance?.severancePayCents ?? '0',
    },
    {
      code: 'noticePay',
      amountCents: fraction.severance?.noticePayCents ?? '0',
    },
    {
      code: 'retirementWithholding',
      amountCents: fraction.severance?.retirementWithholdingCents ?? '0',
    },
    { code: 'otherDeduction', amountCents: terms.otherDeductionCents },
  );
  const severancePay = BigInt(fraction.severance?.severancePayCents ?? '0');
  const noticePay = BigInt(fraction.severance?.noticePayCents ?? '0');
  const sumLines = (codes: readonly PayrollLineCode[]) =>
    lines
      .filter((line) => codes.includes(line.code))
      .reduce((sum, line) => sum + BigInt(line.amountCents), 0n);
  const deduction = sumLines(PAYROLL_DEDUCTION_LINE_CODES);
  const exactNet = addRatios(
    exactRegular,
    exactAllowance,
    exactAttendanceBonus,
    exactMealAllowance,
    exactOvertime,
    exactHolidayPay,
    exactDayOffSickPay,
    negateRatio(exactLeaveDeduction),
    negateRatio(exactAbsenceDeduction),
    negateRatio(exactChildcareReductionDeduction),
    ratio(
      calendarLeavePay +
        otherWage +
        bonus +
        injuryCompensation +
        annualLeavePay +
        severancePay +
        noticePay -
        (deduction -
          leaveDeduction -
          absenceDeduction -
          childcareReductionDeduction),
    ),
  );
  if (exactNet.numerator < 0n) blockers.push('negativeNetPay');
  lines.push({
    code: 'roundingAdjustment',
    amountCents: (
      ceilDollars(exactNet) -
      (sumLines(PAYROLL_EARNING_LINE_CODES) - deduction)
    ).toString(),
  });
  const gross = sumLines(PAYROLL_EARNING_LINE_CODES);
  return {
    lines,
    grossCents: gross.toString(),
    deductionCents: deduction.toString(),
    netCents: (gross - deduction).toString(),
    employerPensionCents: resolved.employerPensionCents,
    employerCosts:
      terms.insurance && fraction.occupationalAccidentRateMicros != null
        ? employerCosts(rules, terms.insurance, {
            contributionDays:
              fraction.contributionDays ?? fraction.coverageDays ?? 30,
            healthCharged:
              fraction.employerHealthCharged ?? fraction.healthCharged ?? true,
            occupationalAccidentRateMicros:
              fraction.occupationalAccidentRateMicros,
          })
        : undefined,
    workedSeconds: days.reduce((sum, day) => sum + day.seconds, 0),
    annualLeavePayoutCents: annualLeavePayouts.map(String),
    blockers: [...new Set(blockers)],
    violations: [...new Set(violations)],
  };
}

export function payrollPeriod(month: string) {
  const [year, number] = month.split('-').map(Number);
  return {
    start: platformMonthStart(year, number - 1),
    end: platformMonthStart(year, number),
  };
}
