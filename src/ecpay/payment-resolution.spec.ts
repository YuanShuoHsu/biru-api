import { paymentResolution } from './payment-resolution.js';

describe('paymentResolution', () => {
  it.each([
    ['direct', true, { source: 'store' }],
    ['direct', false, { source: 'brand' }],
    ['franchise', true, { source: 'store' }],
    [
      'franchise',
      false,
      { source: null, reason: 'franchiseMissingCredentials' },
    ],
    ['unclassified', true, { source: null, reason: 'unclassified' }],
    ['unclassified', false, { source: null, reason: 'unclassified' }],
  ] as const)(
    '%s，門市有自己的金流特店：%s',
    (operatingType, hasStoreMerchant, expected) => {
      expect(paymentResolution(operatingType, hasStoreMerchant)).toEqual(
        expected,
      );
    },
  );
});
