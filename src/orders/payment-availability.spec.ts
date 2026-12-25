import { paymentMethodEnum } from '../db/schema/orders.js';

import {
  cashCollectorOf,
  paymentUnavailableReason,
} from './payment-availability.js';

const reasonsOf = (
  context: Partial<Parameters<typeof paymentUnavailableReason>[1]>,
) =>
  Object.fromEntries(
    paymentMethodEnum.enumValues.flatMap((method) => {
      const reason = paymentUnavailableReason(method, {
        cashCollector: 'cashDevice',
        isTablet: false,
        mode: 'counter',
        onlinePaymentAvailable: true,
        ...context,
      });

      return reason ? [[method, reason]] : [];
    }),
  );

describe('cashCollectorOf', () => {
  it('門市沒有登記現金機台時由店員收', () => {
    expect(cashCollectorOf([])).toBe('staff');
  });

  it('有啟用中的現金機台時由機台收', () => {
    expect(cashCollectorOf(['inactive', 'active'])).toBe('cashDevice');
  });

  it('登記過的現金機台都停用時沒有人收', () => {
    expect(cashCollectorOf(['inactive'])).toBeNull();
  });
});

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

  it('由店員收現金時可以付現金', () => {
    expect(reasonsOf({ cashCollector: 'staff' })).toEqual({});
  });

  it('門市沒有人能收現金時不能付現金', () => {
    expect(reasonsOf({ cashCollector: null })).toEqual({
      Cash: 'cashUnavailableForStore',
    });
  });

  it('店內平板不能輸入卡號或使用 Apple Pay，現金與掃碼付款照常', () => {
    expect(reasonsOf({ isTablet: true, mode: 'dineIn' })).toEqual({
      ApplePay: 'cardUnavailableOnTablet',
      Credit: 'cardUnavailableOnTablet',
    });
  });

  it('門市不能線上付款時只剩現金能用', () => {
    expect(
      reasonsOf({ isTablet: true, onlinePaymentAvailable: false }),
    ).toEqual(
      Object.fromEntries(
        paymentMethodEnum.enumValues
          .filter((method) => method !== 'Cash')
          .map((method) => [method, 'onlinePaymentUnavailableForStore']),
      ),
    );
  });
});
