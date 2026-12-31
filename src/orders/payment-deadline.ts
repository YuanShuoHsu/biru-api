import { PICKUP_MIN_LEAD_MINUTES } from '../common/constants/pickup.js';
import type { Order } from '../db/schema/orders.js';

export const PAYMENT_WINDOW_MS = 60 * 60 * 1000;

export const LIMITED_STOCK_PAYMENT_WINDOW_MS = 15 * 60 * 1000;

export const MIN_PAYMENT_WINDOW_MS = 10 * 60 * 1000;

type PayableOrder = Pick<
  Order,
  | 'createdAt'
  | 'heldModifierStock'
  | 'heldOfferStock'
  | 'paymentMethod'
  | 'pickupTime'
>;

export const paymentDeadlineOf = ({
  createdAt,
  heldModifierStock,
  heldOfferStock,
  paymentMethod,
  pickupTime,
}: PayableOrder): Date => {
  const holdsLimitedStock =
    paymentMethod !== 'Cash' && !!(heldOfferStock ?? heldModifierStock);
  const latest =
    createdAt.getTime() +
    (holdsLimitedStock ? LIMITED_STOCK_PAYMENT_WINDOW_MS : PAYMENT_WINDOW_MS);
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

export const unpaidDeadlineOf = (
  found: PayableOrder & Pick<Order, 'orderStatus'>,
): Date | null =>
  found.orderStatus === 'OrderPaymentDue' && found.paymentMethod !== 'Cash'
    ? paymentDeadlineOf(found)
    : null;
