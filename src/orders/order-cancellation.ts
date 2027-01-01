import type { Order } from '../db/schema/orders.js';
import { beforeAutoCapture } from '../ecpay/utils/full-card-refund.js';

import { getRefundChannel, isRefundable } from './order-transitions.js';
import { unpaidDeadlineOf } from './payment-deadline.js';

const CANCEL_BUFFER_MS = 5 * 60 * 1000;

type CancellableOrder = Pick<
  Order,
  | 'createdAt'
  | 'fireAt'
  | 'firedAt'
  | 'heldModifierStock'
  | 'heldOfferStock'
  | 'mode'
  | 'orderStatus'
  | 'paymentDate'
  | 'paymentMethod'
  | 'pickupTime'
  | 'prepaidPlanId'
  | 'total'
>;

export const isSelfCancellable = (found: CancellableOrder): boolean =>
  found.mode === 'pickup' &&
  !!found.pickupTime &&
  isRefundable(found) &&
  (Number(found.total) === 0 ||
    getRefundChannel(found.paymentMethod) === 'ecpay');

export const cancellableUntilOf = (
  found: CancellableOrder,
  now = new Date(),
): Date | null => {
  const deadline = unpaidDeadlineOf(found);
  if (deadline) return now < deadline ? deadline : null;

  if (
    !isSelfCancellable(found) ||
    found.orderStatus !== 'OrderProcessing' ||
    !found.fireAt ||
    found.firedAt
  )
    return null;

  const beforeFire = new Date(found.fireAt.getTime() - CANCEL_BUFFER_MS);
  const until = Number(found.total)
    ? beforeAutoCapture(beforeFire)
    : beforeFire;

  return now < until ? until : null;
};
