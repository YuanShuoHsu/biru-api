import { paymentMethodEnum } from '../db/schema/orders.js';

import { paymentUnavailableReason } from './payment-availability.js';

const reasonsOf = (
  context: Partial<Parameters<typeof paymentUnavailableReason>[1]>,
) =>
  Object.fromEntries(
    paymentMethodEnum.enumValues.flatMap((method) => {
      const reason = paymentUnavailableReason(method, {
        hasCashDevice: true,
        isTablet: false,
        mode: 'counter',
        ...context,
      });

      return reason ? [[method, reason]] : [];
    }),
  );

describe('paymentUnavailableReason', () => {
  it.each(['counter', 'dineIn', 'driveThru'] as const)(
    '%s 在顧客自己的裝置上所有付款方式都能用',
    (mode) => {
      expect(reasonsOf({ mode })).toEqual({});
    },
  );

  it('預約自取不能付現金', () => {
    expect(reasonsOf({ mode: 'pickup' })).toEqual({
      Cash: 'cashUnavailableForMode',
    });
  });

  it('門市沒有啟用中的現金機台時不能付現金', () => {
    expect(reasonsOf({ hasCashDevice: false })).toEqual({
      Cash: 'cashUnavailableForStore',
    });
  });

  it('店內平板不能輸入卡號或使用 Apple Pay，現金與掃碼付款照常', () => {
    expect(reasonsOf({ isTablet: true, mode: 'dineIn' })).toEqual({
      ApplePay: 'cardUnavailableOnTablet',
      Credit: 'cardUnavailableOnTablet',
    });
  });
});
