import { eq } from 'drizzle-orm';

import { findNewCustomerRefusal } from '../coupons/new-customers.js';
import type { Coupon } from '../db/schema/coupons.js';
import {
  partner,
  partnerCode,
  partnerCommissionPlan,
  partnerOrder,
} from '../db/schema/partners.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const isPartnerCodeDisabled = async (
  db: Pick<DrizzleDB, 'select'>,
  couponId: string,
): Promise<boolean> => {
  const [found] = await db
    .select({ disabledAt: partnerCode.disabledAt })
    .from(partnerCode)
    .where(eq(partnerCode.couponId, couponId));
  return !found || found.disabledAt !== null;
};

// 和建立訂單同一個 transaction，優惠券核銷後呼叫
export const recordPartnerOrder = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  {
    coupon,
    orderId,
    userId,
  }: {
    coupon: Pick<Coupon, 'id' | 'issueTrigger'>;
    orderId: string;
    userId: string;
  },
): Promise<void> => {
  if (coupon.issueTrigger !== 'partner') return;

  const [plan] = await tx
    .select({
      commissionType: partnerCommissionPlan.commissionType,
      commissionValue: partnerCommissionPlan.commissionValue,
      newCustomerCommissionValue:
        partnerCommissionPlan.newCustomerCommissionValue,
    })
    .from(partnerCode)
    .innerJoin(partner, eq(partner.id, partnerCode.partnerId))
    .innerJoin(
      partnerCommissionPlan,
      eq(partnerCommissionPlan.id, partner.commissionPlanId),
    )
    .where(eq(partnerCode.couponId, coupon.id));
  if (!plan) return;

  const isNewCustomer =
    (await findNewCustomerRefusal(tx, userId, orderId)) === null;

  await tx.insert(partnerOrder).values({
    orderId,
    couponId: coupon.id,
    commissionType: plan.commissionType,
    commissionValue:
      (isNewCustomer ? plan.newCustomerCommissionValue : null) ??
      plan.commissionValue,
    isNewCustomer,
  });
};
