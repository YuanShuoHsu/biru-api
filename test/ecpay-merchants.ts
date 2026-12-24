import type { ConfigService } from '@nestjs/config';

import type { DrizzleDB } from '../src/drizzle/drizzle.module.js';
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

const configOf = (mode: 'Production' | 'Test') => {
  const config: Record<string, string | undefined> = {
    ECPAY_BASE_HASH_IV: BRAND_CREDENTIALS.hashIv,
    ECPAY_BASE_HASH_KEY: BRAND_CREDENTIALS.hashKey,
    ECPAY_BASE_MERCHANT_ID: BRAND_CREDENTIALS.merchantId,
    ECPAY_CREDIT_CHECK_CODE: BRAND_CREDENTIALS.creditCheckCode,
    ECPAY_OPERATION_MODE: mode,
  };
  const get = (key: string) => config[key];

  return { get, getOrThrow: get } as unknown as ConfigService;
};

export const createPaymentMerchants = (
  db: DrizzleDB,
  mode: 'Production' | 'Test' = 'Production',
) => new EcpayPaymentMerchantService(configOf(mode), db);

export const createMerchantSettings = (db: DrizzleDB) =>
  new EcpayMerchantsService(db, configOf('Production'));
