import { PICKUP_MIN_LEAD_MINUTES } from '../common/constants/pickup.js';
import type { Order } from '../db/schema/orders.js';

export const PAYMENT_WINDOW_MS = 60 * 60 * 1000;

export const MIN_PAYMENT_WINDOW_MS = 10 * 60 * 1000;

export const paymentDeadlineOf = (
  createdAt: Date,
  pickupTime: Date | null,
): Date => {
  const latest = createdAt.getTime() + PAYMENT_WINDOW_MS;
  if (!pickupTime) return new Date(latest);

  return new Date(
    Math.max(
      createdAt.getTime() + MIN_PAYMENT_WINDOW_MS,
      Math.min(
        latest,
        pickupTime.getTime() - PICKUP_MIN_LEAD_MINUTES * 60 * 1000,
      ),
    ),
  );
};

export const unpaidDeadlineOf = ({
  createdAt,
  orderStatus,
  paymentMethod,
  pickupTime,
}: Pick<
  Order,
  'createdAt' | 'orderStatus' | 'paymentMethod' | 'pickupTime'
>): Date | null =>
  orderStatus === 'OrderPaymentDue' && paymentMethod !== 'Cash'
    ? paymentDeadlineOf(createdAt, pickupTime)
    : null;
