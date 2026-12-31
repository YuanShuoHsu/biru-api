import { and, desc, eq, gte, isNull, type SQL } from 'drizzle-orm';

import { DAY_MS } from '../common/constants/timezone.js';
import { order } from '../db/schema/orders.js';
import { prepaidPurchase } from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

const PAUSE_WINDOW_DAYS = 30;
export const PAUSE_AFTER_REFUNDS = 3;

// 綠界發不出券而退整筆的不是客人反悔，不計入次數
export const IS_SELF_REFUND: SQL = and(
  eq(refund.reasonCode, 'customerSelfCancelled'),
  isNull(prepaidPurchase.refundId),
)!;

export const findPurchasePausedUntil = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
): Promise<Date | null> => {
  const recent = await db
    .select({ createdAt: refund.createdAt })
    .from(refund)
    .innerJoin(order, eq(order.id, refund.orderId))
    .innerJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
    .where(
      and(
        IS_SELF_REFUND,
        eq(order.userId, userId),
        gte(
          refund.createdAt,
          new Date(Date.now() - PAUSE_WINDOW_DAYS * DAY_MS),
        ),
      ),
    )
    .orderBy(desc(refund.createdAt))
    .limit(PAUSE_AFTER_REFUNDS);
  const earliest = recent[PAUSE_AFTER_REFUNDS - 1];

  return earliest
    ? new Date(earliest.createdAt.getTime() + PAUSE_WINDOW_DAYS * DAY_MS)
    : null;
};
