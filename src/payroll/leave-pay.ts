import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import {
  auditChanges,
  hasPublishedPayroll,
  type Transaction,
  writeAudit,
} from '../attendance/attendance-audit.js';
import { CALENDAR_LEAVE_KINDS } from '../attendance/leave-rules.js';
import { loadMedicalLedger } from '../attendance/medical-leave.js';
import { platformDateString } from '../common/constants/timezone.js';
import {
  type attendanceEmployee,
  attendanceLeaveCase,
  attendanceLeaveType,
  type StatutoryLeaveKind,
} from '../db/schema/attendance.js';
import { payrollTerms, type PayrollTerms } from '../db/schema/payroll.js';

import { roundRatio } from './payroll-calculation.js';
import {
  agreedWageCents,
  averageDailyWage,
  lastMonthWageCents,
  wageRaiseCents,
  wageReferenceDate,
} from './severance.js';

const bigMax = (a: bigint, b: bigint) => (a > b ? a : b);

export const statutoryDailyPayCents = async (
  tx: Transaction,
  employee: typeof attendanceEmployee.$inferSelect,
  kind: StatutoryLeaveKind,
  { eventDate, startsAt }: { eventDate: Date; startsAt: Date },
) => {
  const wagesBefore = wageReferenceDate(kind, { eventDate, startsAt });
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
  const raise = await wageRaiseCents(tx, employee.id, history, {
    from: wagesBefore,
    startsAt,
    to: startsAt,
  });
  const wageOf = (terms: PayrollTerms) =>
    agreedWageCents(tx, employee.id, terms, {
      before: wagesBefore,
      startsAt,
    });
  const reference =
    history.find(({ effectiveFrom }) => effectiveFrom <= wagesBefore) ??
    current;
  const agreedWage = bigMax(
    await wageOf(current.terms),
    (await wageOf(reference.terms)) + raise,
  );
  const hourly = reference.terms.salaryType === 'hourly';
  const agreed = roundRatio(
    hourly && current.terms.salaryType === 'hourly'
      ? agreedWage
      : bigMax(
          agreedWage,
          (await lastMonthWageCents(tx, employee.id, wagesBefore)) + raise,
        ),
    30n,
  );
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
    hourly,
    skipUnpublished: true,
  });
  const average = averageWage
    ? roundRatio(averageWage.numerator, averageWage.denominator) +
      roundRatio(raise, 30n)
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
