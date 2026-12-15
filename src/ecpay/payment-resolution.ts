import type { OrganizationOperatingType } from '../db/schema/organizations.js';

export const PAYMENT_MERCHANT_SOURCES = ['store', 'brand'] as const;
export type PaymentMerchantSource = (typeof PAYMENT_MERCHANT_SOURCES)[number];

export const PAYMENT_RESOLUTION_REASONS = [
  'unclassified',
  'franchiseMissingCredentials',
] as const;
export type PaymentResolutionReason =
  (typeof PAYMENT_RESOLUTION_REASONS)[number];

export type PaymentResolution = {
  source: PaymentMerchantSource | null;
  reason?: PaymentResolutionReason;
};

export const paymentResolution = (
  operatingType: OrganizationOperatingType,
  hasStoreMerchant: boolean,
): PaymentResolution => {
  if (operatingType === 'unclassified')
    return { source: null, reason: 'unclassified' };
  if (hasStoreMerchant) return { source: 'store' };
  if (operatingType === 'franchise')
    return { source: null, reason: 'franchiseMissingCredentials' };

  return { source: 'brand' };
};
