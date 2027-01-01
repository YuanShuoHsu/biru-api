import { and, asc, eq, gt, gte, inArray, lt, ne, sql } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';
import {
  countedRequestStatuses,
  NOTICE_TERMINATION_REASONS,
  scheduledWorkSeconds,
  SEVERANCE_TERMINATION_REASONS,
} from '../attendance/attendance-rules.js';
import { anniversary, isCalendarLeave } from '../attendance/leave-rules.js';
import {
  DAY_MS,
  platformDateString,
  platformMidnight,
} from '../common/constants/timezone.js';
import {
  attendanceEvent,
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceRequest,
  attendanceShift,
  type attendanceEmployee,
  type AttendanceTerminationReason,
  type StatutoryLeaveKind,
} from '../db/schema/attendance.js';
import {
  payrollStatement,
  type PayrollTerms,
  type WithholdingTable,
} from '../db/schema/payroll.js';

import { monthDays, NORMAL_DAILY_SECONDS } from './leave-pay.js';
import {
  addRatios,
  hourlyRate,
  ratio,
  type Ratio,
  recurringAllowanceCents,
} from './payroll-calculation.js';
import { calendarLeaveDailyFloor } from './payroll-period.js';

export const NEW_PENSION_SYSTEM_START = new Date('2005-07-01T00:00:00+08:00');

const AVERAGE_WAGE_MONTHS = 6;

const HOURLY_AVERAGE_FLOOR_PERCENT = 60n;

const RETIREMENT_WITHHOLDING_BP = 600n;

const NON_RESIDENT_RETIREMENT_WITHHOLDING_BP = 1800n;

const BP = 10000n;

// 施行細則 §2 第 2、3、5、6、7 款：這些假別的期間與工資不計入平均工資
const AVERAGE_WAGE_EXCLUDED_KINDS: readonly StatutoryLeaveKind[] = [
  'sick',
  'hospitalSick',
  'pregnancyRest',
  'menstrual',
  'familyCare',
  'parental',
  'childcare',
  'occupationalInjury',
];

const REDUCED_PAY_EXCLUDED_KINDS: readonly StatutoryLeaveKind[] = [
  'maternity',
  'miscarriage28',
  'miscarriage7',
  'miscarriage5',
];

function seniority(hiredAt: Date, terminatedAt: Date) {
  let months = 0;
  while (anniversary(hiredAt, months + 1) <= terminatedAt) months++;
  const days = Math.round(
    (platformMidnight(terminatedAt.getTime()) -
      platformMidnight(anniversary(hiredAt, months).getTime())) /
      DAY_MS,
  );
  return { years: Math.floor(months / 12), months: months % 12, days };
}

type Seniority = ReturnType<typeof seniority>;

function noticeDays({ years, months }: Seniority) {
  const total = years * 12 + months;
  return total < 3 ? 0 : total < 12 ? 10 : total < 36 ? 20 : 30;
}

function severanceMonths(
  { years, months, days }: Seniority,
  pensionScheme: boolean,
) {
  if (!pensionScheme)
    return {
      numerator: BigInt(years * 12 + months + (days > 0 ? 1 : 0)),
      denominator: 12n,
    };
  const numerator = BigInt(years * 4380 + months * 365 + days * 12);
  const cap = 6n * 8760n;
  return {
    numerator: numerator < cap ? numerator : cap,
    denominator: 8760n,
  };
}

function retirementIncome(
  table: WithholdingTable,
  amountCents: bigint,
  { years, months, days }: Seniority,
) {
  const halfYears =
    BigInt(years * 2) + (months || days ? (months < 6 ? 1n : 2n) : 0n);
  const exempt =
    (BigInt(table.retirementExemptPerYear) * 100n * halfYears) / 2n;
  const halfTaxable =
    (BigInt(table.retirementHalfTaxablePerYear) * 100n * halfYears) / 2n;
  return amountCents <= exempt
    ? 0n
    : amountCents <= halfTaxable
      ? (amountCents - exempt) / 2n
      : (halfTaxable - exempt) / 2n + (amountCents - halfTaxable);
}

function retirementWithholding(
  table: WithholdingTable,
  amountCents: bigint,
  seniority: Seniority,
  nonResident: boolean,
  exemptTaxCents: bigint,
) {
  const income = retirementIncome(table, amountCents, seniority);
  const tax =
    ((income *
      (nonResident
        ? NON_RESIDENT_RETIREMENT_WITHHOLDING_BP
        : RETIREMENT_WITHHOLDING_BP)) /
      BP /
      100n) *
    100n;
  return !nonResident && tax <= exemptTaxCents ? 0n : tax;
}

const dayRange = (from: number, to: number) => {
  const dates: string[] = [];
  for (let day = platformMidnight(from); day < to; day += DAY_MS)
    dates.push(platformDateString(new Date(day)));
  return dates;
};

const monthOf = (date: string) => date.slice(0, 7);

const shiftDays = (
  shifts: (typeof attendanceShift.$inferSelect)[],
  leave: { startsAt: Date; endsAt: Date },
) => {
  const days = new Map<
    string,
    { dayKind: string; leaveSeconds: number; totalSeconds: number }
  >();
  for (const shift of shifts) {
    const date = platformDateString(shift.startsAt);
    const day = days.get(date);
    days.set(date, {
      dayKind: shift.dayKind,
      leaveSeconds:
        (day?.leaveSeconds ?? 0) +
        scheduledWorkSeconds(
          shift,
          leave.startsAt.getTime(),
          leave.endsAt.getTime(),
        ),
      totalSeconds: (day?.totalSeconds ?? 0) + scheduledWorkSeconds(shift),
    });
  }
  return [...days]
    .map(([date, day]) => ({ date, ...day }))
    .filter(({ leaveSeconds }) => leaveSeconds > 0);
};

interface AverageWageInput {
  employee: typeof attendanceEmployee.$inferSelect;
  terminatedAt: Date;
  currentMonth: string;
  currentWageCents: bigint;
  termsAt: (date: Date) => PayrollTerms;
  hourly: boolean;
}

export async function averageDailyWage(
  tx: Transaction,
  input: AverageWageInput,
) {
  const { employee, terminatedAt, currentMonth, termsAt } = input;
  const windowEnd = platformMidnight(terminatedAt.getTime());
  const windowStart = Math.max(
    anniversary(new Date(windowEnd), -AVERAGE_WAGE_MONTHS).getTime(),
    platformMidnight(employee.hiredAt.getTime()),
  );
  const employedDates = dayRange(
    employee.hiredAt.getTime(),
    terminatedAt.getTime(),
  );
  const windowDates = new Set(dayRange(windowStart, windowEnd));
  const months = [
    ...new Set([...windowDates].map(monthOf).filter((m) => m < currentMonth)),
  ];
  const statements = months.length
    ? await tx
        .select({
          month: payrollStatement.month,
          snapshot: payrollStatement.snapshot,
        })
        .from(payrollStatement)
        .where(
          and(
            eq(payrollStatement.employeeId, employee.id),
            eq(payrollStatement.status, 'published'),
            inArray(payrollStatement.month, months),
          ),
        )
    : [];
  if (statements.length !== months.length) return null;
  const leaves = await tx
    .select({
      request: attendanceRequest,
      kind: attendanceLeaveType.statutoryKind,
      dailyPayCents: attendanceLeaveCase.dailyPayCents,
    })
    .from(attendanceRequest)
    .innerJoin(
      attendanceLeaveType,
      eq(attendanceLeaveType.id, attendanceRequest.leaveTypeId),
    )
    .leftJoin(
      attendanceLeaveCase,
      eq(attendanceLeaveCase.id, attendanceRequest.leaveCaseId),
    )
    .where(
      and(
        eq(attendanceRequest.employeeId, employee.id),
        eq(attendanceRequest.kind, 'leave'),
        inArray(attendanceRequest.status, countedRequestStatuses),
        lt(attendanceRequest.startsAt, new Date(windowEnd)),
        sql`${attendanceRequest.endsAt} > ${new Date(
          `${monthOf(platformDateString(new Date(windowStart)))}-01T00:00:00+08:00`,
        )}`,
      ),
    )
    .orderBy(asc(attendanceRequest.startsAt));
  const shifts = leaves.length
    ? await tx
        .select()
        .from(attendanceShift)
        .where(
          and(
            eq(attendanceShift.employeeId, employee.id),
            ne(attendanceShift.status, 'cancelled'),
            gt(
              attendanceShift.endsAt,
              new Date(
                Math.min(
                  ...leaves.map(({ request }) => request.startsAt.getTime()),
                ) - DAY_MS,
              ),
            ),
            lt(
              attendanceShift.startsAt,
              new Date(
                Math.max(
                  ...leaves.map(({ request }) => request.endsAt.getTime()),
                ) + DAY_MS,
              ),
            ),
          ),
        )
        .orderBy(asc(attendanceShift.startsAt))
    : [];
  const excludedDates = new Set<string>();
  const excludedPay = new Map<string, bigint>();
  const addPay = (month: string, cents: bigint) =>
    excludedPay.set(month, (excludedPay.get(month) ?? 0n) + cents);
  for (const { request, kind, dailyPayCents } of leaves) {
    const paidPercent = BigInt(request.paidPercent ?? 0);
    if (
      !AVERAGE_WAGE_EXCLUDED_KINDS.includes(kind) &&
      !(REDUCED_PAY_EXCLUDED_KINDS.includes(kind) && paidPercent < 100n)
    )
      continue;
    const dates = dayRange(
      request.startsAt.getTime(),
      request.endsAt.getTime(),
    );
    for (const date of dates) excludedDates.add(date);
    if (kind === 'occupationalInjury') continue;
    if (isCalendarLeave(kind))
      for (const date of dates) {
        const { monthlyCents, monthDays: days } = calendarLeaveDailyFloor(
          termsAt(new Date(`${date}T00:00:00+08:00`)),
          monthDays(monthOf(date)),
          false,
        );
        const dailyPay = BigInt(dailyPayCents ?? '0') * days;
        addPay(
          monthOf(date),
          ((dailyPay > monthlyCents ? dailyPay : monthlyCents) * paidPercent) /
            (days * 100n),
        );
      }
    else {
      const terms = termsAt(request.startsAt);
      const rate = hourlyRate(terms, 0);
      const addSeconds = (date: string, seconds: number) =>
        addPay(
          monthOf(date),
          (rate.numerator * BigInt(Math.round(seconds))) /
            (rate.denominator * 3600n),
        );
      const covered = shiftDays(shifts, request);
      const dayOffs = covered.filter(({ dayKind }) => dayKind !== 'workday');
      // 育兒假的請假時數以日計，不是當天排定的時數
      const paidSeconds =
        dayOffs.length || kind === 'childcare'
          ? covered
              .filter(({ dayKind }) => dayKind === 'workday')
              .reduce((sum, { leaveSeconds }) => sum + leaveSeconds, 0)
          : (request.leaveMinutes ?? 0) * 60;
      addSeconds(dates[0], (paidSeconds * Number(paidPercent)) / 100);
      // 這些日子的本薪照給，不隨請假的給薪比例減少
      for (const { date, dayKind, leaveSeconds, totalSeconds } of dayOffs)
        if (terms.salaryType === 'monthly' || dayKind !== 'restDay')
          addSeconds(
            date,
            ((terms.salaryType === 'monthly'
              ? NORMAL_DAILY_SECONDS
              : Math.min(totalSeconds, NORMAL_DAILY_SECONDS)) *
              leaveSeconds) /
              totalSeconds,
          );
    }
  }
  const wageOf = (month: string) => {
    if (month === currentMonth) return input.currentWageCents;
    const snapshot = statements.find((row) => row.month === month)!.snapshot;
    const line = (code: string) =>
      snapshot.lines
        .filter((item) => item.code === code)
        .reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
    return (
      BigInt(snapshot.grossCents) -
      line('injuryCompensation') -
      line('severancePay') -
      line('noticePay') -
      line('bonus') -
      line('dayOffSickPay')
    );
  };
  let totalCents = 0n;
  let totalDays = 0;
  for (const month of new Set([...windowDates].map(monthOf))) {
    const included = employedDates.filter(
      (date) => monthOf(date) === month && !excludedDates.has(date),
    );
    const inWindow = included.filter((date) => windowDates.has(date));
    if (!included.length || !inWindow.length) continue;
    const base = wageOf(month) - (excludedPay.get(month) ?? 0n);
    totalCents +=
      ((base > 0n ? base : 0n) * BigInt(inWindow.length)) /
      BigInt(included.length);
    totalDays += inWindow.length;
  }
  if (!totalDays) return null;
  const daily = ratio(totalCents, BigInt(totalDays));
  if (input.hourly) {
    const workedDates = new Set(
      (
        await tx
          .select({ occurredAt: attendanceEvent.occurredAt })
          .from(attendanceEvent)
          .where(
            and(
              eq(attendanceEvent.employeeId, employee.id),
              eq(attendanceEvent.action, 'clockIn'),
              gte(attendanceEvent.occurredAt, new Date(windowStart)),
              lt(attendanceEvent.occurredAt, new Date(windowEnd)),
            ),
          )
      )
        .map(({ occurredAt }) => platformDateString(occurredAt))
        .filter((date) => !excludedDates.has(date)),
    );
    const floor = ratio(
      totalCents * HOURLY_AVERAGE_FLOOR_PERCENT,
      BigInt(workedDates.size) * 100n,
    );
    if (
      workedDates.size &&
      floor.numerator * daily.denominator > daily.numerator * floor.denominator
    )
      return floor;
  }
  return daily;
}

// https://www.mol.gov.tw/1607/28690/2282/2284/2290/7111/post
function averageMonthDays(hiredAt: Date, terminatedAt: Date) {
  const end = platformMidnight(terminatedAt.getTime());
  const sixMonthsAgo = anniversary(
    new Date(end),
    -AVERAGE_WAGE_MONTHS,
  ).getTime();
  const hired = platformMidnight(hiredAt.getTime());
  const dates = dayRange(Math.max(sixMonthsAgo, hired), end);
  if (hired <= sixMonthsAgo)
    return ratio(BigInt(dates.length), BigInt(AVERAGE_WAGE_MONTHS));
  const daysByMonth = new Map<string, number>();
  for (const date of dates)
    daysByMonth.set(monthOf(date), (daysByMonth.get(monthOf(date)) ?? 0) + 1);
  const months = [...daysByMonth].reduce(
    (sum, [month, days]) =>
      addRatios(sum, ratio(BigInt(days), BigInt(monthDays(month)))),
    ratio(0n),
  );
  return ratio(BigInt(dates.length) * months.denominator, months.numerator);
}

export const owesSeverance = (reason: AttendanceTerminationReason | null) =>
  !!reason && SEVERANCE_TERMINATION_REASONS.includes(reason);

export const owesNotice = (reason: AttendanceTerminationReason | null) =>
  !!reason && NOTICE_TERMINATION_REASONS.includes(reason);

export function terminationPay({
  averageWage,
  employee,
  pensionScheme,
  terminatedAt,
  terms,
  weeklyMinutes,
  table,
  nonResident,
  exemptTaxCents,
}: {
  averageWage: Ratio;
  employee: typeof attendanceEmployee.$inferSelect;
  pensionScheme: boolean;
  terminatedAt: Date;
  terms: PayrollTerms;
  weeklyMinutes: number;
  table: WithholdingTable;
  nonResident: boolean;
  exemptTaxCents: bigint;
}) {
  const length = seniority(employee.hiredAt, terminatedAt);
  const months = severanceMonths(length, pensionScheme);
  const monthlyDays = averageMonthDays(employee.hiredAt, terminatedAt);
  const dailyWageCents = averageWage.numerator / averageWage.denominator;
  const severancePay = owesSeverance(employee.terminationReason)
    ? (averageWage.numerator * monthlyDays.numerator * months.numerator) /
      (averageWage.denominator * monthlyDays.denominator * months.denominator)
    : 0n;
  const noticedDays = employee.terminationNoticedAt
    ? Math.floor(
        (platformMidnight(terminatedAt.getTime()) -
          platformMidnight(employee.terminationNoticedAt.getTime())) /
          DAY_MS,
      )
    : 0;
  const shortfall = owesNotice(employee.terminationReason)
    ? Math.max(0, noticeDays(length) - noticedDays)
    : 0;
  const agreedDaily =
    terms.salaryType === 'monthly'
      ? (BigInt(terms.salaryCents) + recurringAllowanceCents(terms)) / 30n
      : (BigInt(terms.salaryCents) * BigInt(Math.min(weeklyMinutes, 2400))) /
        (5n * 60n);
  const noticePay =
    BigInt(shortfall) *
    (agreedDaily > dailyWageCents ? agreedDaily : dailyWageCents);
  const whole = (cents: bigint) => (cents / 100n) * 100n;
  const retirementPay = whole(severancePay) + whole(noticePay);
  return {
    severancePayCents: whole(severancePay).toString(),
    noticePayCents: whole(noticePay).toString(),
    retirementIncomeCents: retirementIncome(
      table,
      retirementPay,
      length,
    ).toString(),
    retirementWithholdingCents: retirementWithholding(
      table,
      retirementPay,
      length,
      nonResident,
      exemptTaxCents,
    ).toString(),
  };
}
