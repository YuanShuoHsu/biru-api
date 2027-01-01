import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  type SQL,
} from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { order } from '../db/schema/orders.js';
import { prepaidPurchase } from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

const PAUSE_WINDOW_DAYS = 30;
export const PAUSE_AFTER_REFUNDS = 3;

export type SelfRefundKind = 'order' | 'prepaid';

const KIND_CONDITIONS: Record<SelfRefundKind, SQL> = {
  // 0 元訂單取消沒有退款手續費，不計入次數
  order: and(isNull(order.prepaidPlanId), gt(refund.amount, '0'))!,
  // 綠界發不出券而退整筆的不是客人反悔，不計入次數
  prepaid: and(
    isNotNull(prepaidPurchase.orderId),
    isNull(prepaidPurchase.refundId),
  )!,
};

const isSelfRefund = (kind: SelfRefundKind): SQL =>
  and(eq(refund.reasonCode, 'customerSelfCancelled'), KIND_CONDITIONS[kind])!;

export const isSelfRefundToday = (kind: SelfRefundKind): SQL =>
  and(
    isSelfRefund(kind),
    gte(refund.createdAt, new Date(platformMidnight(Date.now()))),
  )!;

export const countSelfRefundsToday = async (
  db: Pick<DrizzleDB, 'select'>,
  kind: SelfRefundKind,
  customer?: SQL,
): Promise<number> => {
  const [{ today }] = await db
    .select({ today: count() })
    .from(refund)
    .innerJoin(order, eq(order.id, refund.orderId))
    .leftJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
    .where(and(isSelfRefundToday(kind), customer));

  return today;
};

export const findSelfRefundPausedUntil = async (
  db: Pick<DrizzleDB, 'select'>,
  kind: SelfRefundKind,
  customer: SQL,
): Promise<Date | null> => {
  const recent = await db
    .select({ createdAt: refund.createdAt })
    .from(refund)
    .innerJoin(order, eq(order.id, refund.orderId))
    .leftJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
    .where(
      and(
        isSelfRefund(kind),
        customer,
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
