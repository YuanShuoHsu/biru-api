import type { OrderMode, PaymentMethod } from '../db/schema/orders.js';

export const paymentUnavailableReasons = [
  'cardUnavailableOnTablet',
  'cashUnavailableForMode',
  'cashUnavailableForStore',
] as const;

export type PaymentUnavailableReason =
  (typeof paymentUnavailableReasons)[number];

export const paymentUnavailableReason = (
  paymentMethod: PaymentMethod,
  {
    hasCashDevice,
    isTablet,
    mode,
  }: { hasCashDevice: boolean; isTablet: boolean; mode: OrderMode },
): PaymentUnavailableReason | null => {
  if (paymentMethod === 'Cash' && mode === 'pickup')
    return 'cashUnavailableForMode';

  if (paymentMethod === 'Cash' && !hasCashDevice)
    return 'cashUnavailableForStore';

  if (isTablet && (paymentMethod === 'ApplePay' || paymentMethod === 'Credit'))
    return 'cardUnavailableOnTablet';

  return null;
};
