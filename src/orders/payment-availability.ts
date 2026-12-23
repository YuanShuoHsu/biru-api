import type { CashDeviceStatus } from '../db/schema/cash-devices.js';
import type { OrderMode, PaymentMethod } from '../db/schema/orders.js';

export const cashCollectors = ['cashDevice', 'staff'] as const;

export type CashCollector = (typeof cashCollectors)[number];

export const cashCollectorOf = (
  deviceStatuses: CashDeviceStatus[],
): CashCollector | null => {
  if (!deviceStatuses.length) return 'staff';

  return deviceStatuses.includes('active') ? 'cashDevice' : null;
};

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
    cashCollector,
    isTablet,
    mode,
  }: {
    cashCollector: CashCollector | null;
    isTablet: boolean;
    mode: OrderMode;
  },
): PaymentUnavailableReason | null => {
  if (paymentMethod === 'Cash' && mode === 'pickup')
    return 'cashUnavailableForMode';

  if (paymentMethod === 'Cash' && !cashCollector)
    return 'cashUnavailableForStore';

  if (isTablet && (paymentMethod === 'ApplePay' || paymentMethod === 'Credit'))
    return 'cardUnavailableOnTablet';

  return null;
};
