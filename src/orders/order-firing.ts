import { and, eq, isNull, sql } from 'drizzle-orm';

import { PICKUP_MIN_LEAD_MINUTES } from '../common/constants/pickup.js';
import { order } from '../db/schema/orders.js';

const MINUTE_MS = 60 * 1000;

export const fireAtOf = (
  pickupTime: Date | null,
  prepMinutes: number,
  paidAt: Date,
): Date =>
  pickupTime
    ? new Date(
        Math.max(
          paidAt.getTime(),
          pickupTime.getTime() -
            Math.max(PICKUP_MIN_LEAD_MINUTES, prepMinutes) * MINUTE_MS,
        ),
      )
    : paidAt;

export const firingSet = (fireAt: Date, now: Date) => ({
  fireAt,
  firedAt: fireAt.getTime() <= now.getTime() ? now : null,
});

export const awaitingFire = () =>
  and(eq(order.orderStatus, 'OrderProcessing'), isNull(order.firedAt))!;

export const PREP_STARTED_AT =
  sql`COALESCE(${order.firedAt}, ${order.paymentDate}, ${order.orderDate})`.mapWith(
    order.orderDate,
  );
