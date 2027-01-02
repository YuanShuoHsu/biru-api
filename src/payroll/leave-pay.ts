import { and, desc, eq, lt, lte, ne } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';
import { scheduledWorkSeconds } from '../attendance/attendance-rules.js';
import { loadMedicalLedger } from '../attendance/medical-leave.js';
import { platformDateString } from '../common/constants/timezone.js';
import {
  type attendanceEmployee,
  attendanceShift,
} from '../db/schema/attendance.js';
import { payrollTerms } from '../db/schema/payroll.js';

import { recurringAllowanceCents, roundRatio } from './payroll-calculation.js';
import { NORMAL_DAILY_SECONDS } from './payroll-period.js';
import { averageDailyWage } from './severance.js';

export const statutoryDailyPayCents = async (
  tx: Transaction,
  employee: typeof attendanceEmployee.$inferSelect,
  startsAt: Date,
) => {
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
      (BigInt(salaryCents) + recurringAllowanceCents(current.terms) + 15n) /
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
  const month = platformDateString(startsAt).slice(0, 7);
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

  return (agreed > average ? agreed : average).toString();
};
