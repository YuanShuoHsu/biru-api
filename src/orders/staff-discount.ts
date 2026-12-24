import { findEmployee } from '../attendance/employee-lookup.js';
import { employeeStatus } from '../attendance/employee-status.js';
import { staffBenefitsToday } from '../attendance/staff-benefits-today.js';
import {
  allocateDiscount,
  sumOrderItems,
} from '../common/utils/order-items.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { ResolvedOrderItem } from './order-pricing.service.js';
import {
  applyStaffMeals,
  type StaffBenefitCounts,
  type StaffMealBlocker,
  type StaffMealClaim,
  type StaffOrderContext,
} from './staff-meals.js';

export interface StaffDiscount {
  availableBenefits: StaffBenefitCounts;
  discount: number;
  employeeId: string;
  // 順序與 items 相同
  itemDiscounts: number[];
  items: ResolvedOrderItem[];
  mealBlockedBy: StaffMealBlocker | null;
  mealClaim: StaffMealClaim | null;
}

export const staffDiscountOf = async (
  db: DrizzleDB,
  organizationId: string,
  userId: string | null,
  ordered: ResolvedOrderItem[],
  context: StaffOrderContext = {},
): Promise<StaffDiscount | null> => {
  if (!userId) return null;

  const employee = await findEmployee({ organizationId, userId }, db);
  if (!employee || employeeStatus(employee) !== 'active') return null;

  const benefits = await staffBenefitsToday(db, employee);
  if (benefits.discountRate === null) return null;

  const { blockedBy, claim, items } = await applyStaffMeals(
    db,
    employee,
    benefits,
    ordered,
    context,
  );
  const lineTotals = items.map((item) =>
    item.prepaidUnitPrice ? 0 : sumOrderItems([item]),
  );
  const discount = Math.round(
    lineTotals.reduce((sum, amount) => sum + amount, 0) *
      (1 - benefits.discountRate),
  );

  if (discount <= 0 && !claim) return null;

  return {
    availableBenefits: {
      drink: benefits.drinks.available,
      meal: benefits.meals.available,
    },
    discount,
    employeeId: employee.id,
    itemDiscounts: allocateDiscount(discount, lineTotals),
    items,
    mealBlockedBy: blockedBy,
    mealClaim: claim,
  };
};
