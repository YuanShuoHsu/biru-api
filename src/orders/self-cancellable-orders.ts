import { and, eq, gt, isNotNull, isNull, or } from 'drizzle-orm';

import { order, type Order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { cancellableUntilOf } from './order-cancellation.js';

// 已付款、開始製作前可以自行取消並全額退款的預約自取
export const findSelfCancellableOrders = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  now = new Date(),
): Promise<Order[]> => {
  const upcoming = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.userId, userId),
        eq(order.orderStatus, 'OrderProcessing'),
        isNotNull(order.paymentDate),
        isNull(order.firedAt),
        gt(order.fireAt, now),
        or(gt(order.total, '0'), gt(order.prepaidValue, '0')),
      ),
    );

  return upcoming.filter((found) => cancellableUntilOf(found, now));
};
