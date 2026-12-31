import type { EcpayIntegration } from '../db/schema/ecpay-payment-attempts.js';
import type { PaymentMethod } from '../db/schema/orders.js';

type AioChoosePayment = 'ApplePay' | 'DigitalPayment' | 'WeiXin';

// https://developers.ecpay.com.tw/9040/
type EmbeddedChoosePaymentList = '1' | '7' | '11';

type EcpayPaymentRoute =
  | {
      integration: 'aio';
      choosePayment: AioChoosePayment;
      choosePaymentList?: EmbeddedChoosePaymentList;
    }
  | {
      integration: 'embedded';
      choosePaymentList: EmbeddedChoosePaymentList;
    };

// integration 是目前實際使用的串接；有 choosePaymentList 的付款方式才能改成 embedded
export const ECPAY_PAYMENT_ROUTES = {
  ApplePay: {
    integration: 'aio',
    choosePayment: 'ApplePay',
    choosePaymentList: '7',
  },
  Cash: null,
  Credit: { integration: 'embedded', choosePaymentList: '1' },
  iPASS: { integration: 'aio', choosePayment: 'DigitalPayment' },
  Jkopay: { integration: 'aio', choosePayment: 'DigitalPayment' },
  TWQR: { integration: 'embedded', choosePaymentList: '11' },
  WeiXin: { integration: 'aio', choosePayment: 'WeiXin' },
  UberEats: null,
  Foodpanda: null,
} as const satisfies Record<PaymentMethod, EcpayPaymentRoute | null>;

export type EmbeddedPaymentMethod = {
  [K in PaymentMethod]: (typeof ECPAY_PAYMENT_ROUTES)[K] extends {
    choosePaymentList: EmbeddedChoosePaymentList;
  }
    ? K
    : never;
}[PaymentMethod];

export const isEmbeddedPaymentMethod = (
  paymentMethod: PaymentMethod,
): paymentMethod is EmbeddedPaymentMethod => {
  const route = ECPAY_PAYMENT_ROUTES[paymentMethod];

  return !!route && 'choosePaymentList' in route;
};

// https://developers.ecpay.com.tw/9083/
export const BANK_PENDING_MS = 40 * 60 * 1000;

// https://developers.ecpay.com.tw/9008/
export const isChargedInSdk = (paymentMethod: PaymentMethod): boolean =>
  paymentMethod === 'ApplePay';

export const paymentIntegrationOf = (
  paymentMethod: PaymentMethod,
): EcpayIntegration | null =>
  ECPAY_PAYMENT_ROUTES[paymentMethod]?.integration ?? null;
