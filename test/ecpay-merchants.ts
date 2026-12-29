import type { ConfigService } from '@nestjs/config';

import type { DrizzleDB } from '../src/drizzle/drizzle.module.js';
import { EcpayInvoiceMerchantService } from '../src/ecpay/services/ecpay-invoice-merchant.service.js';
import { EcpayMerchantsService } from '../src/ecpay/services/ecpay-merchants.service.js';
import {
  type EcpayCredentials,
  EcpayPaymentMerchantService,
} from '../src/ecpay/services/ecpay-payment-merchant.service.js';

// 綠界官方測試帳號：https://developers.ecpay.com.tw/8981/
export const BRAND_CREDENTIALS: EcpayCredentials = {
  merchantId: '3002607',
  hashKey: 'pwFHCqoQZGmho4w6',
  hashIv: 'EkRm7iFT261dpevs',
  creditCheckCode: '59997889',
};

export const STORE_CREDENTIALS: EcpayCredentials = {
  merchantId: '2000132',
  hashKey: '5294y06JbISpM5x9',
  hashIv: 'v77hoKGq4kWxNNIS',
};

// 綠界官方票券測試帳號：https://developers.ecpay.com.tw/32150/
export const TICKET_CREDENTIALS: EcpayCredentials = {
  merchantId: '3085676',
  hashKey: 'p2aDaZxWSZfx3weI',
  hashIv: 'GukfyCOrgSc39ok6',
};

const TICKET_MERCHANT_CONFIG = {
  ECPAY_TICKET_MERCHANT_ID: TICKET_CREDENTIALS.merchantId,
  ECPAY_TICKET_PAYMENT_HASH_IV: TICKET_CREDENTIALS.hashIv,
  ECPAY_TICKET_PAYMENT_HASH_KEY: TICKET_CREDENTIALS.hashKey,
};

export const TEST_INVOICE_CREDENTIALS: EcpayCredentials = {
  merchantId: '2000132',
  hashKey: 'ejCk326UnaZWKisg',
  hashIv: 'q9jcZX8Ib9LM8wYk',
};

const configOf = (
  mode: 'Production' | 'Test',
  extra: Record<string, string> = {},
) => {
  const config: Record<string, string | undefined> = {
    ECPAY_BASE_HASH_IV: BRAND_CREDENTIALS.hashIv,
    ECPAY_BASE_HASH_KEY: BRAND_CREDENTIALS.hashKey,
    ECPAY_BASE_MERCHANT_ID: BRAND_CREDENTIALS.merchantId,
    ECPAY_CREDIT_CHECK_CODE: BRAND_CREDENTIALS.creditCheckCode,
    ECPAY_INVOICE_HASH_IV: TEST_INVOICE_CREDENTIALS.hashIv,
    ECPAY_INVOICE_HASH_KEY: TEST_INVOICE_CREDENTIALS.hashKey,
    ECPAY_INVOICE_MERCHANT_ID: TEST_INVOICE_CREDENTIALS.merchantId,
    ECPAY_OPERATION_MODE: mode,
    ...extra,
  };
  const get = (key: string) => config[key];

  return { get, getOrThrow: get } as unknown as ConfigService;
};

export const createPaymentMerchants = (
  db: DrizzleDB,
  mode: 'Production' | 'Test' = 'Production',
) => new EcpayPaymentMerchantService(configOf(mode), db);

export const createTicketPaymentMerchants = (
  db: DrizzleDB,
  mode: 'Production' | 'Test',
) =>
  new EcpayPaymentMerchantService(configOf(mode, TICKET_MERCHANT_CONFIG), db);

export const createInvoiceMerchants = (
  db: DrizzleDB,
  mode: 'Production' | 'Test' = 'Production',
) => new EcpayInvoiceMerchantService(configOf(mode), db);

// 測試環境一律用綠界測試特店，不查資料庫
export const testInvoiceMerchants = createInvoiceMerchants(
  {} as DrizzleDB,
  'Test',
);

export const createMerchantSettings = (db: DrizzleDB) =>
  new EcpayMerchantsService(db, configOf('Production'));
