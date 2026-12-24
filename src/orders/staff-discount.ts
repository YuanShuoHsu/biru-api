import { staffBenefitsToday } from '../attendance/staff-benefits-today.js';
import { findEmployee } from '../attendance/employee-lookup.js';
import { employeeStatus } from '../attendance/employee-status.js';
import {
  allocateDiscount,
  sumOrderItems,
} from '../common/utils/order-items.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { ResolvedOrderItem } from './order-pricing.service.js';

export interface StaffDiscount {
  discount: number;
  employeeId: string;
  itemDiscounts: number[];
}

export const staffDiscountOf = async (
  db: DrizzleDB,
  organizationId: string,
  userId: string | null,
  items: Pick<
    ResolvedOrderItem,
    'orderQuantity' | 'prepaidUnitPrice' | 'unitPrice'
  >[],
): Promise<StaffDiscount | null> => {
  if (!userId) return null;

  const employee = await findEmployee({ organizationId, userId }, db);
  if (!employee || employeeStatus(employee) !== 'active') return null;

  const { discountRate } = await staffBenefitsToday(db, employee);
  if (discountRate === null) return null;

  const lineTotals = items.map((item) =>
    item.prepaidUnitPrice ? 0 : sumOrderItems([item]),
  );
  const discount = Math.round(
    lineTotals.reduce((sum, amount) => sum + amount, 0) * (1 - discountRate),
  );

  if (discount <= 0) return null;

  return {
    discount,
    employeeId: employee.id,
    itemDiscounts: allocateDiscount(discount, lineTotals),
  };
};
