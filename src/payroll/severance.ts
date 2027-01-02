import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  ne,
  sql,
  type SQL,
} from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';
import {
  countedRequestStatuses,
  NOTICE_TERMINATION_REASONS,
  overlapMs,
  scheduledWorkIntervals,
  scheduledWorkSeconds,
  SEVERANCE_TERMINATION_REASONS,
} from '../attendance/attendance-rules.js';
import {
  anniversary,
  effectivePaidPercent,
  isCalendarLeave,
} from '../attendance/leave-rules.js';
import {
  isMedicalLeave,
  medicalPaidSeconds,
  type MedicalSegment,
} from '../attendance/medical-leave.js';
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
  type payrollTerms,
  type PayrollLineCode,
  type PayrollSnapshot,
  type PayrollTerms,
  type WithholdingTable,
} from '../db/schema/payroll.js';

import {
  addRatios,
  hourlyRate,
  ratio,
  type Ratio,
  recurringAllowanceCents,
} from './payroll-calculation.js';
import {
  calendarLeaveDailyFloor,
  monthDays,
  NORMAL_DAILY_SECONDS,
} from './payroll-period.js';

export const NEW_PENSION_SYSTEM_START = new Date('2005-07-01T00:00:00+08:00');

const AVERAGE_WAGE_MONTHS = 6;

// 半天的請假以小數日計，放大成整數才能用 bigint 算
const DAY_SCALE = 1_000_000;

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

const AVERAGE_WAGE_SUBTRACTED_LINES: readonly PayrollLineCode[] = [
  'injuryCompensation',
  'severancePay',
  'noticePay',
  'bonus',
  'dayOffSickPay',
  'leaveDeduction',
  'absenceDeduction',
  'childcareReductionDeduction',
];

type PayLines = Pick<PayrollSnapshot, 'grossCents' | 'lines'>;

const sumLines = ({ lines }: PayLines, codes: readonly PayrollLineCode[]) =>
  lines
    .filter(({ code }) => codes.includes(code))
    .reduce((sum, { amountCents }) => sum + BigInt(amountCents), 0n);

export const averageWageBaseCents = (statement: PayLines) =>
  BigInt(statement.grossCents) -
  sumLines(statement, AVERAGE_WAGE_SUBTRACTED_LINES);

// https://www.mol.gov.tw/1607/1632/1640/19031/
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=31
// 以約定工資計，請假與缺勤不扣：https://bola.gov.taipei/News_Content.aspx?n=FDEDF5DCB0A26A46&sms=87415A8B9CE81B16&s=3874F3A6068B1CDF
export const normalHoursWageCents = (statement: PayLines) =>
  sumLines(statement, [
    'basePay',
    'allowance',
    'attendanceBonus',
    'mealAllowance',
    'otherWage',
  ]);

export const lastMonthWageCents = async (
  tx: Transaction,
  employeeId: string,
  startsAt: Date,
) => {
  const date = platformDateString(startsAt);
  const statements = await tx
    .select({ snapshot: payrollStatement.snapshot })
    .from(payrollStatement)
    .where(
      and(
        eq(payrollStatement.employeeId, employeeId),
        eq(payrollStatement.status, 'published'),
        lt(payrollStatement.month, date.slice(0, 7)),
        lte(payrollStatement.paidOn, date),
      ),
    )
    .orderBy(desc(payrollStatement.month));
  // 產假與公傷病假的工資已含日薪裡的獎金，再除以 30 會讓下一次請假的日薪越滾越高
  const statement = statements.find(({ snapshot }) =>
    snapshot.lines.every(
      ({ amountCents, code }) =>
        amountCents === '0' ||
        (code !== 'calendarLeavePay' && code !== 'injuryCompensation'),
    ),
  );

  return statement ? normalHoursWageCents(statement.snapshot) : 0n;
};

interface WageReference {
  before: Date;
  startsAt: Date;
}

// 時薪以 before 前最後一個平日的排班時數換算成月薪；沒有時看之後、請假開始當天以前的第一個平日
export const agreedWageCents = async (
  tx: Transaction,
  employeeId: string,
  terms: PayrollTerms,
  { before, startsAt }: WageReference,
) => {
  const allowance = recurringAllowanceCents(terms);
  if (terms.salaryType === 'monthly')
    return BigInt(terms.salaryCents) + allowance;
  const workdays = (range: SQL | undefined, order: SQL) =>
    tx
      .select()
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, employeeId),
          ne(attendanceShift.status, 'cancelled'),
          eq(attendanceShift.dayKind, 'workday'),
          range,
        ),
      )
      .orderBy(order);
  const [shift] = [
    ...(await workdays(
      lt(attendanceShift.startsAt, before),
      desc(attendanceShift.startsAt),
    ).limit(1)),
    ...(await workdays(
      and(
        gte(attendanceShift.startsAt, before),
        lt(attendanceShift.startsAt, new Date(startsAt.getTime() + DAY_MS)),
      ),
      asc(attendanceShift.startsAt),
    ).limit(1)),
  ];
  const day = shift && platformMidnight(shift.startsAt.getTime());
  const shifts = shift
    ? await workdays(
        and(
          gte(attendanceShift.startsAt, new Date(day)),
          lt(attendanceShift.startsAt, new Date(day + DAY_MS)),
        ),
        asc(attendanceShift.startsAt),
      )
    : [];
  const seconds = Math.min(
    shifts.reduce((sum, row) => sum + scheduledWorkSeconds(row), 0),
    NORMAL_DAILY_SECONDS,
  );

  return seconds
    ? (BigInt(terms.salaryCents) * BigInt(seconds) * 30n) / 3600n + allowance
    : 0n;
};

// https://web.tainan.gov.tw/labor/News_Content.aspx?n=553&s=3697
export const wageRaiseCents = async (
  tx: Transaction,
  employeeId: string,
  history: Pick<typeof payrollTerms.$inferSelect, 'effectiveFrom' | 'terms'>[],
  { from, startsAt, to }: { from: Date; startsAt: Date; to: Date },
) => {
  const before = history.find(({ effectiveFrom }) => effectiveFrom <= from);
  if (!before) return 0n;
  const beforeWage = await agreedWageCents(tx, employeeId, before.terms, {
    before: from,
    startsAt,
  });
  if (!beforeWage) return 0n;
  const effective = new Map<number, PayrollTerms>();
  for (const { effectiveFrom, terms } of history)
    if (
      effectiveFrom > from &&
      effectiveFrom <= to &&
      !effective.has(effectiveFrom.getTime())
    )
      effective.set(effectiveFrom.getTime(), terms);
  let highest = beforeWage;
  for (const terms of effective.values()) {
    const wage = await agreedWageCents(tx, employeeId, terms, {
      before: from,
      startsAt,
    });
    if (wage > highest) highest = wage;
  }

  return highest - beforeWage;
};

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=31
export const wageReferenceDate = (
  kind: StatutoryLeaveKind,
  { eventDate, startsAt }: { eventDate: Date; startsAt: Date },
) =>
  kind === 'occupationalInjury' && eventDate < startsAt ? eventDate : startsAt;

export const caseMonthlyWageCents = async (
  tx: Transaction,
  kind: StatutoryLeaveKind,
  leaveCase: Pick<
    typeof attendanceLeaveCase.$inferSelect,
    'dailyPayCents' | 'employeeId' | 'eventDate' | 'startsAt'
  >,
  {
    terms,
    termsAt,
    raiseCents = 0n,
  }: {
    terms: PayrollTerms;
    termsAt: (date: Date) => PayrollTerms;
    raiseCents?: bigint;
  },
) => {
  const caseWage = BigInt(leaveCase.dailyPayCents ?? '0') * 30n;
  if (!caseWage) return 0n;
  const referenceDate = wageReferenceDate(kind, leaveCase);
  const before = termsAt(referenceDate);
  if (terms.salaryType === 'hourly' && before.salaryType === 'hourly')
    return 0n;
  const agreedCents =
    before.salaryType === 'monthly'
      ? BigInt(before.salaryCents) + recurringAllowanceCents(before)
      : 0n;
  const paidWage = await lastMonthWageCents(
    tx,
    leaveCase.employeeId,
    referenceDate,
  );
  const lastWage =
    (paidWage > agreedCents ? paidWage : agreedCents) + raiseCents;

  return lastWage < caseWage ? lastWage : caseWage;
};

interface AverageWageInput {
  medicalSegments: MedicalSegment[];
  employee: typeof attendanceEmployee.$inferSelect;
  terminatedAt: Date;
  currentMonth: string;
  currentWageCents: bigint;
  termsAt: (date: Date) => PayrollTerms;
  hourly: boolean;
  skipUnpublished?: boolean;
  extraDays?: number;
}

// 不計入的日數往前推計補足（https://www.mol.gov.tw/1607/28690/2282/2284/2290/7157/post）
export async function averageDailyWage(
  tx: Transaction,
  input: AverageWageInput,
): Promise<Ratio | null> {
  const {
    employee,
    terminatedAt,
    currentMonth,
    termsAt,
    extraDays = 0,
  } = input;
  const windowEnd = platformMidnight(terminatedAt.getTime());
  const hiredDay = platformMidnight(employee.hiredAt.getTime());
  const windowStartWith = (days: number) =>
    Math.max(
      anniversary(new Date(windowEnd), -AVERAGE_WAGE_MONTHS).getTime() -
        days * DAY_MS,
      hiredDay,
    );
  const windowStart = windowStartWith(extraDays);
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
  const leaves = await tx
    .select({
      request: attendanceRequest,
      kind: attendanceLeaveType.statutoryKind,
      typePaidPercent: attendanceLeaveType.paidPercent,
      leaveCase: attendanceLeaveCase,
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
  const excludedDays = new Map<string, number>();
  const exclude = (date: string, fraction = 1) =>
    excludedDays.set(
      date,
      Math.min(1, (excludedDays.get(date) ?? 0) + fraction),
    );
  const countedDays = (dates: string[]) =>
    BigInt(
      Math.round(
        dates.reduce(
          (sum, date) => sum + 1 - (excludedDays.get(date) ?? 0),
          0,
        ) * DAY_SCALE,
      ),
    );
  const excludedPay = new Map<string, bigint>();
  const addPay = (month: string, cents: bigint) =>
    excludedPay.set(month, (excludedPay.get(month) ?? 0n) + cents);
  const unpaidPay = new Map<string, bigint>();
  const otherWageOf = (month: string) => {
    const statement = statements.find((row) => row.month === month);
    return statement ? sumLines(statement.snapshot, ['otherWage']) : 0n;
  };
  const payOf = (terms: PayrollTerms, seconds: number, otherWage = 0n) => {
    const rate = hourlyRate(terms, 0, otherWage);
    return (
      (rate.numerator * BigInt(Math.round(seconds))) /
      (rate.denominator * 3600n)
    );
  };
  for (const { request, kind, typePaidPercent, leaveCase } of leaves) {
    const paidPercent = BigInt(request.paidPercent ?? 0);
    if (
      !AVERAGE_WAGE_EXCLUDED_KINDS.includes(kind) &&
      !(REDUCED_PAY_EXCLUDED_KINDS.includes(kind) && paidPercent < 100n)
    ) {
      const terms = termsAt(request.startsAt);
      if (terms.salaryType === 'monthly' && !isCalendarLeave(kind))
        for (const { date, dayKind, leaveSeconds } of shiftDays(
          shifts,
          request,
        ))
          if (dayKind === 'workday')
            unpaidPay.set(
              date,
              (unpaidPay.get(date) ?? 0n) +
                payOf(
                  terms,
                  (leaveSeconds *
                    (100 -
                      (request.paidPercent ??
                        effectivePaidPercent(kind, typePaidPercent)))) /
                    100,
                  otherWageOf(monthOf(date)),
                ),
            );
      continue;
    }
    const dates = dayRange(
      request.startsAt.getTime(),
      request.endsAt.getTime(),
    );
    if (kind === 'childcare' || isCalendarLeave(kind))
      for (const date of dates) exclude(date);
    if (kind === 'occupationalInjury') continue;
    if (isCalendarLeave(kind)) {
      const caseWages = new Map<PayrollTerms, bigint>();
      for (const date of dates) {
        const terms = termsAt(new Date(`${date}T00:00:00+08:00`));
        if (leaveCase && !caseWages.has(terms))
          caseWages.set(
            terms,
            await caseMonthlyWageCents(tx, kind, leaveCase, { terms, termsAt }),
          );
        const { numerator, denominator } = calendarLeaveDailyFloor(
          terms,
          monthDays(monthOf(date)),
          null,
          caseWages.get(terms),
        );
        const dailyPay = BigInt(leaveCase?.dailyPayCents ?? '0') * denominator;
        addPay(
          monthOf(date),
          ((dailyPay > numerator ? dailyPay : numerator) * paidPercent) /
            (denominator * 100n),
        );
      }
    } else {
      const terms = termsAt(request.startsAt);
      const addSeconds = (date: string, seconds: number) =>
        addPay(monthOf(date), payOf(terms, seconds));
      const segments = input.medicalSegments.filter(
        ({ requestId }) => requestId === request.id,
      );
      // 長期病假以曆日扣薪，例假日也在內，不能再當成本薪照給
      const calendarDates = new Set<string>();
      if (terms.salaryType === 'monthly')
        for (const { start, end, paidFraction } of segments.filter(
          ({ calendar }) => calendar,
        ))
          for (const date of dayRange(start, end)) {
            calendarDates.add(date);
            const day = new Date(`${date}T00:00:00+08:00`).getTime();
            addSeconds(
              date,
              (overlapMs({ start, end }, day, day + DAY_MS) / 3000) *
                paidFraction,
            );
          }
      const leaveDays = shiftDays(shifts, request);
      for (const { date, leaveSeconds, totalSeconds } of leaveDays)
        exclude(date, leaveSeconds / totalSeconds);
      for (const date of segments
        .filter(({ calendar }) => calendar)
        .flatMap(({ start, end }) => dayRange(start, end)))
        exclude(date);
      // 時薪的週末沒有另外給薪，請假跨週末時要一起排除，否則平均工資會被拉低；月薪的週末有薪水，不能排除
      if (terms.salaryType === 'hourly')
        for (const date of dates) {
          const day = new Date(`${date}T00:00:00+08:00`).getTime();
          if (
            !leaveDays.length ||
            (!leaveDays.some((row) => row.date === date) &&
              request.startsAt.getTime() <= day &&
              request.endsAt.getTime() >= day + DAY_MS)
          )
            exclude(date);
        }
      const covered = shiftDays(shifts, request).filter(
        ({ date }) => !calendarDates.has(date),
      );
      const dayOffs = covered.filter(({ dayKind }) => dayKind !== 'workday');
      // 育兒假的請假時數以日計，不是當天排定的時數
      const paidSeconds =
        dayOffs.length || kind === 'childcare'
          ? covered
              .filter(({ dayKind }) => dayKind === 'workday')
              .reduce((sum, { leaveSeconds }) => sum + leaveSeconds, 0)
          : (request.leaveMinutes ?? 0) * 60;
      if (isMedicalLeave(kind)) {
        for (const shift of shifts) {
          const date = platformDateString(shift.startsAt);
          if (shift.dayKind === 'workday' && !calendarDates.has(date))
            addSeconds(
              date,
              scheduledWorkIntervals(shift).reduce(
                (sum, { start, end }) =>
                  sum + medicalPaidSeconds(segments, request.id, start, end),
                0,
              ),
            );
        }
      } else addSeconds(dates[0], (paidSeconds * Number(paidPercent)) / 100);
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
  const excludedDaysSince = (start: number) =>
    Math.ceil(
      dayRange(start, windowEnd).reduce(
        (sum, date) => sum + (excludedDays.get(date) ?? 0),
        0,
      ) - 1e-6,
    );
  let missingDays = extraDays;
  for (
    let next = excludedDaysSince(windowStart);
    next > missingDays;
    next = excludedDaysSince(windowStartWith(missingDays))
  )
    missingDays = next;
  if (windowStartWith(missingDays) < windowStart)
    return averageDailyWage(tx, { ...input, extraDays: missingDays });
  for (const date of windowDates) {
    if (
      monthOf(date) >= currentMonth ||
      (excludedDays.get(date) ?? 0) >= 1 ||
      statements.some(({ month }) => month === monthOf(date))
    )
      continue;
    if (!input.skipUnpublished) return null;
    windowDates.delete(date);
  }
  const wageOf = (month: string) =>
    month === currentMonth
      ? input.currentWageCents
      : averageWageBaseCents(
          statements.find((row) => row.month === month)!.snapshot,
        );
  let totalCents = 0n;
  let totalDays = 0n;
  for (const month of new Set([...windowDates].map(monthOf))) {
    const included = employedDates.filter((date) => monthOf(date) === month);
    const inWindow = included.filter((date) => windowDates.has(date));
    const includedDays = countedDays(included);
    const inWindowDays = countedDays(inWindow);
    if (!includedDays || !inWindowDays) continue;
    let base = wageOf(month) - (excludedPay.get(month) ?? 0n);
    let unpaidInWindow = 0n;
    if (inWindowDays < includedDays) {
      // 期間外的扣款不能攤進期間內；缺勤和減少工時查不到是哪一天，就不扣
      const sumUnpaid = (dates: string[]) =>
        dates.reduce((sum, date) => sum + (unpaidPay.get(date) ?? 0n), 0n);
      unpaidInWindow = sumUnpaid(inWindow);
      base +=
        sumUnpaid(included) +
        sumLines(statements.find((row) => row.month === month)!.snapshot, [
          'absenceDeduction',
          'childcareReductionDeduction',
        ]);
    }
    const wage = (base * inWindowDays) / includedDays - unpaidInWindow;
    totalCents += wage > 0n ? wage : 0n;
    totalDays += inWindowDays;
  }
  if (!totalDays) return null;
  const daily = ratio(totalCents * BigInt(DAY_SCALE), totalDays);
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
        .filter((date) => windowDates.has(date)),
    );
    const workedDays = countedDays([...workedDates]);
    const floor = ratio(
      totalCents * HOURLY_AVERAGE_FLOOR_PERCENT * BigInt(DAY_SCALE),
      workedDays * 100n,
    );
    if (
      workedDays &&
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
          (5n * 60n) +
        recurringAllowanceCents(terms) / 30n;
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
