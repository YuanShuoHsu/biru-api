import { and, eq, inArray, isNull } from 'drizzle-orm';

import { userCoupon } from '../db/schema/coupons.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { findSelfCancellableOrders } from '../orders/self-cancellable-orders.js';

// 還能自行取消、全額退款的預約單換來的券，等到不能取消才能用，否則用掉券再取消就白拿
export const findHeldCouponIds = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  now = new Date(),
): Promise<Set<string>> => {
  const cancellable = await findSelfCancellableOrders(db, userId, now);
  if (!cancellable.length) return new Set();

  const coupons = await db
    .select({
      createdAt: userCoupon.createdAt,
      id: userCoupon.id,
      source: userCoupon.source,
      sourceOrderId: userCoupon.sourceOrderId,
    })
    .from(userCoupon)
    .where(
      and(
        eq(userCoupon.userId, userId),
        inArray(userCoupon.source, ['memberTier', 'spend']),
        isNull(userCoupon.usedAt),
      ),
    );

  return new Set(
    coupons
      .filter(({ createdAt, source, sourceOrderId }) =>
        cancellable.some(({ id, paymentDate }) =>
          source === 'spend'
            ? id === sourceOrderId
            : paymentDate && paymentDate <= createdAt,
        ),
      )
      .map(({ id }) => id),
  );
};
