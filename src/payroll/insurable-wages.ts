import { and, eq, inArray } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';
import { payrollStatement } from '../db/schema/payroll.js';

export const precedingMonths = (month: string, count: number) => {
  const [year, number] = month.split('-').map(Number);

  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, number - 2 - index, 1));

    return date.toISOString().slice(0, 7);
  });
};

// 請假、遲到、曠工少領的工資不能用來調降投保金額，所以不從應發合計扣除
// https://www.nhi.gov.tw/ch/dl-81751-47f08c544b6d47f99e8e0227066ddb56-1.pdf
// https://www.bli.gov.tw/0022930.html
export const insurableWages = async (
  tx: Transaction,
  employeeId: string,
  months: string[],
) =>
  (
    await tx
      .select({
        month: payrollStatement.month,
        snapshot: payrollStatement.snapshot,
      })
      .from(payrollStatement)
      .where(
        and(
          eq(payrollStatement.employeeId, employeeId),
          eq(payrollStatement.status, 'published'),
          inArray(payrollStatement.month, months),
        ),
      )
  ).map(({ month, snapshot }) => ({
    month,
    cents: [
      'annualLeavePay',
      'injuryCompensation',
      'severancePay',
      'noticePay',
      'bonus',
    ].reduce(
      (cents, excluded) =>
        snapshot.lines
          .filter(({ code }) => code === excluded)
          .reduce((sum, { amountCents }) => sum - BigInt(amountCents), cents),
      BigInt(snapshot.grossCents),
    ),
  }));

export const averageMonthlyWage = (wages: { cents: bigint }[]) =>
  Number(wages.reduce((sum, { cents }) => sum + cents, 0n)) /
  100 /
  wages.length;
