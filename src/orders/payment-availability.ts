import type { OrderMode, PaymentMethod } from '../db/schema/orders.js';

export const paymentUnavailableReasons = [
  'cardUnavailableOnTablet',
  'cashUnavailableForMode',
] as const;

export type PaymentUnavailableReason =
  (typeof paymentUnavailableReasons)[number];

export const paymentUnavailableReason = (
  paymentMethod: PaymentMethod,
  { isTablet, mode }: { isTablet: boolean; mode: OrderMode },
): PaymentUnavailableReason | null => {
  if (paymentMethod === 'Cash' && mode === 'pickup')
    return 'cashUnavailableForMode';

  if (isTablet && (paymentMethod === 'ApplePay' || paymentMethod === 'Credit'))
    return 'cardUnavailableOnTablet';

  return null;
};
