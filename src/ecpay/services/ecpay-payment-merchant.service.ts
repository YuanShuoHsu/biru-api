import { eq, getTableColumns } from 'drizzle-orm';

import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { decryptField } from '../../common/utils/field-encryption.js';
import { ecpayPaymentAttempt } from '../../db/schema/ecpay-payment-attempts.js';
import {
  ecpayPaymentMerchant,
  organizationPaymentMerchant,
} from '../../db/schema/ecpay-merchants.js';
import { order } from '../../db/schema/orders.js';
import { DRIZZLE, type DrizzleDB } from '../../drizzle/drizzle.module.js';
import { badRequestError, notFoundError } from '../../orders/order-errors.js';

import { getEcpayMode } from '../ecpay.config.js';
import { findPaymentResolution } from '../utils/find-payment-resolution.js';

export interface EcpayCredentials {
  merchantId: string;
  hashKey: string;
  hashIv: string;
  creditCheckCode?: string;
}

export interface OrderPaymentMerchant {
  credentials: EcpayCredentials;
  storeMerchantId: string | null;
}

@Injectable()
export class EcpayPaymentMerchantService {
  private readonly brand: EcpayCredentials;
  private readonly isTest: boolean;

  constructor(
    configService: ConfigService,
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
  ) {
    this.brand = {
      merchantId: configService.getOrThrow('ECPAY_BASE_MERCHANT_ID'),
      hashKey: configService.getOrThrow('ECPAY_BASE_HASH_KEY'),
      hashIv: configService.getOrThrow('ECPAY_BASE_HASH_IV'),
      creditCheckCode: configService.get('ECPAY_CREDIT_CHECK_CODE'),
    };
    this.isTest = getEcpayMode(configService) === 'Test';
  }

  async forOrder(orderId: string): Promise<OrderPaymentMerchant> {
    const [found] = await this.db
      .select({
        organizationId: order.sellerId,
        prepaidPlanId: order.prepaidPlanId,
      })
      .from(order)
      .where(eq(order.id, orderId));
    if (!found) throw notFoundError('orderNotFound');

    const { source } = await findPaymentResolution(
      this.db,
      found.organizationId,
    );
    // 電子票券以品牌特店發行，只能用品牌特店收到的款項
    if (!source || (found.prepaidPlanId && source !== 'brand'))
      throw badRequestError('onlinePaymentUnavailableForStore');

    // 門市的特店沒有對應的綠界測試帳號
    if (source === 'brand' || this.isTest)
      return { credentials: this.brand, storeMerchantId: null };

    const [merchant] = await this.db
      .select(getTableColumns(ecpayPaymentMerchant))
      .from(organizationPaymentMerchant)
      .innerJoin(
        ecpayPaymentMerchant,
        eq(
          ecpayPaymentMerchant.merchantId,
          organizationPaymentMerchant.paymentMerchantId,
        ),
      )
      .where(
        eq(organizationPaymentMerchant.organizationId, found.organizationId),
      );
    if (!merchant) throw badRequestError('onlinePaymentUnavailableForStore');

    return {
      credentials: this.toCredentials(merchant),
      storeMerchantId: merchant.merchantId,
    };
  }

  async find(merchantId: string | null): Promise<EcpayCredentials | null> {
    if (
      merchantId === null ||
      merchantId === this.brand.merchantId ||
      this.isTest
    )
      return this.brand;

    const merchant = await this.db.query.ecpayPaymentMerchant.findFirst({
      where: eq(ecpayPaymentMerchant.merchantId, merchantId),
    });

    return merchant ? this.toCredentials(merchant) : null;
  }

  async get(merchantId: string | null): Promise<EcpayCredentials> {
    const credentials = await this.find(merchantId);
    if (!credentials)
      throw new Error(`找不到綠界金流特店 ${merchantId} 的金鑰`);

    return credentials;
  }

  async forTrade(merchantTradeNo: string): Promise<EcpayCredentials> {
    const attempt = await this.findAttempt(merchantTradeNo);

    return this.get(attempt?.merchantId ?? null);
  }

  async forNotification({
    MerchantID,
    MerchantTradeNo,
  }: Record<string, unknown>): Promise<EcpayCredentials | null> {
    if (typeof MerchantTradeNo !== 'string') return null;

    const attempt = await this.findAttempt(MerchantTradeNo);
    if (!attempt) return null;

    const credentials = await this.find(attempt.merchantId);

    return credentials?.merchantId === MerchantID ? credentials : null;
  }

  private findAttempt(merchantTradeNo: string) {
    return this.db.query.ecpayPaymentAttempt.findFirst({
      where: eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
      columns: { merchantId: true },
    });
  }

  private toCredentials(
    merchant: typeof ecpayPaymentMerchant.$inferSelect,
  ): EcpayCredentials {
    return {
      merchantId: merchant.merchantId,
      hashKey: decryptField(merchant.encryptedHashKey, 'ecpayMerchant'),
      hashIv: decryptField(merchant.encryptedHashIv, 'ecpayMerchant'),
      ...(merchant.encryptedCreditCheckCode && {
        creditCheckCode: decryptField(
          merchant.encryptedCreditCheckCode,
          'ecpayMerchant',
        ),
      }),
    };
  }
}
