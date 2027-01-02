import { and, desc, eq, gte, inArray, lt, lte, ne } from 'drizzle-orm';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import {
  auditChanges,
  hasPublishedPayroll,
  type Transaction,
  writeAudit,
} from '../attendance/attendance-audit.js';
import { scheduledWorkSeconds } from '../attendance/attendance-rules.js';
import { CALENDAR_LEAVE_KINDS } from '../attendance/leave-rules.js';
import { loadMedicalLedger } from '../attendance/medical-leave.js';
import { platformDateString } from '../common/constants/timezone.js';
import {
  type attendanceEmployee,
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceShift,
  type StatutoryLeaveKind,
} from '../db/schema/attendance.js';
import { payrollStatement, payrollTerms } from '../db/schema/payroll.js';

import { recurringAllowanceCents, roundRatio } from './payroll-calculation.js';
import { NORMAL_DAILY_SECONDS } from './payroll-period.js';
import { averageDailyWage, normalHoursWageCents } from './severance.js';

const bigMax = (a: bigint, b: bigint) => (a > b ? a : b);

const lastMonthWageCents = async (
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

export const statutoryDailyPayCents = async (
  tx: Transaction,
  employee: typeof attendanceEmployee.$inferSelect,
  kind: StatutoryLeaveKind,
  { eventDate, startsAt }: { eventDate: Date; startsAt: Date },
) => {
  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=31
  // 事故後調薪，補償也跟著調整，所以約定工資仍看請假開始日：https://web.tainan.gov.tw/labor/News_Content.aspx?n=553&s=3697
  const wagesBefore =
    kind === 'occupationalInjury' && eventDate < startsAt
      ? eventDate
      : startsAt;
  const history = await tx
    .select()
    .from(payrollTerms)
    .where(
      and(
        eq(payrollTerms.employeeId, employee.id),
        lte(payrollTerms.effectiveFrom, startsAt),
      ),
    )
    .orderBy(desc(payrollTerms.effectiveFrom), desc(payrollTerms.version));
  const current = history.at(0);
  if (!current) return null;
  const { salaryCents, salaryType } = current.terms;
  let agreed: bigint;
  if (salaryType === 'monthly')
    agreed =
      (bigMax(
        BigInt(salaryCents) + recurringAllowanceCents(current.terms),
        await lastMonthWageCents(tx, employee.id, wagesBefore),
      ) +
        15n) /
      30n;
  else {
    const [lastWorkday] = await tx
      .select()
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, employee.id),
          ne(attendanceShift.status, 'cancelled'),
          eq(attendanceShift.dayKind, 'workday'),
          lt(attendanceShift.startsAt, startsAt),
        ),
      )
      .orderBy(desc(attendanceShift.startsAt))
      .limit(1);
    const seconds = lastWorkday
      ? Math.min(scheduledWorkSeconds(lastWorkday), NORMAL_DAILY_SECONDS)
      : 0;
    agreed = (BigInt(salaryCents) * BigInt(seconds) + 1800n) / 3600n;
  }
  const month = platformDateString(wagesBefore).slice(0, 7);
  const averageWage = await averageDailyWage(tx, {
    medicalSegments: (await loadMedicalLedger(tx, employee)).segments,
    employee,
    terminatedAt: new Date(`${month}-01T00:00:00+08:00`),
    currentMonth: month,
    currentWageCents: 0n,
    termsAt: (date) =>
      (history.find(({ effectiveFrom }) => effectiveFrom <= date) ?? current)
        .terms,
    hourly: salaryType === 'hourly',
    skipUnpublished: true,
  });
  const average = averageWage
    ? roundRatio(averageWage.numerator, averageWage.denominator)
    : 0n;

  return bigMax(agreed, average).toString();
};

export const refreshLeaveCaseDailyPay = async (
  tx: Transaction,
  actor: AttendanceActor,
  employee: typeof attendanceEmployee.$inferSelect,
  from: Date,
) => {
  const cases = await tx
    .select({
      leaveCase: attendanceLeaveCase,
      kind: attendanceLeaveType.statutoryKind,
    })
    .from(attendanceLeaveCase)
    .innerJoin(
      attendanceLeaveType,
      eq(attendanceLeaveType.id, attendanceLeaveCase.leaveTypeId),
    )
    .where(
      and(
        eq(attendanceLeaveCase.employeeId, employee.id),
        gte(attendanceLeaveCase.startsAt, from),
        inArray(
          attendanceLeaveType.statutoryKind,
          CALENDAR_LEAVE_KINDS.filter((kind) => kind !== 'parental'),
        ),
      ),
    );
  for (const { kind, leaveCase } of cases) {
    if (
      await hasPublishedPayroll(
        tx,
        actor.organizationId,
        employee.id,
        leaveCase.startsAt,
        leaveCase.endsAt,
      )
    )
      continue;
    const dailyPayCents = await statutoryDailyPayCents(
      tx,
      employee,
      kind,
      leaveCase,
    );
    if (!Number(dailyPayCents) || dailyPayCents === leaveCase.dailyPayCents)
      continue;
    await tx
      .update(attendanceLeaveCase)
      .set({ dailyPayCents })
      .where(eq(attendanceLeaveCase.id, leaveCase.id));
    await writeAudit(
      tx,
      actor,
      'leaveCase.update',
      leaveCase.id,
      auditChanges(leaveCase, { dailyPayCents }),
    );
  }
};
