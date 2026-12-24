import { type SQL, and, eq, isNull, ne, notInArray } from 'drizzle-orm';

import { coupon } from '../db/schema/coupons.js';
import { ORDER_TERMINAL_STATUSES, order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { isNotFullyRefunded } from '../orders/counted-orders.js';

export const NEW_CUSTOMER_REFUSALS = [
  'firstPurchaseCompleted',
  'newCustomerOfferUsed',
] as const;
export type NewCustomerRefusal = (typeof NEW_CUSTOMER_REFUSALS)[number];

// 會員為什麼不能用新客優惠；null = 可以用。購買預購券不算消費，兌換成餐點並出餐才算
export const findNewCustomerRefusal = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  exceptOrderId?: string,
): Promise<NewCustomerRefusal | null> => {
  const hasOrder = async (where: SQL | undefined) => {
    const [found] = await db
      .select({ id: order.id })
      .from(order)
      .leftJoin(coupon, eq(coupon.id, order.couponId))
      .where(and(eq(order.userId, userId), where))
      .limit(1);
    return !!found;
  };

  if (
    await hasOrder(
      and(
        eq(order.orderStatus, 'OrderDelivered'),
        isNull(order.prepaidPlanId),
        isNotFullyRefunded,
      ),
    )
  )
    return 'firstPurchaseCompleted';

  return (await hasOrder(
    and(
      eq(coupon.newCustomerOnly, true),
      notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
      exceptOrderId ? ne(order.id, exceptOrderId) : undefined,
    ),
  ))
    ? 'newCustomerOfferUsed'
    : null;
};
