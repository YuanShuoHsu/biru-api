import { eq, getTableColumns } from 'drizzle-orm';

import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  decryptField,
  encryptField,
} from '../../common/utils/field-encryption.js';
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
  private readonly ticket: EcpayCredentials | null;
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
    const ticketMerchantId = configService.get<string>(
      'ECPAY_TICKET_MERCHANT_ID',
    );
    this.ticket = ticketMerchantId
      ? {
          merchantId: ticketMerchantId,
          hashKey: configService.getOrThrow('ECPAY_TICKET_PAYMENT_HASH_KEY'),
          hashIv: configService.getOrThrow('ECPAY_TICKET_PAYMENT_HASH_IV'),
          creditCheckCode: configService.get('ECPAY_TICKET_CREDIT_CHECK_CODE'),
        }
      : null;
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
    // 電子票券由品牌發行，只有用品牌特店收款的門市能賣
    if (!source || (found.prepaidPlanId && source !== 'brand'))
      throw badRequestError('onlinePaymentUnavailableForStore');

    if (found.prepaidPlanId && this.ticket) {
      await this.saveMerchant(this.ticket);

      return {
        credentials: this.ticket,
        storeMerchantId: this.ticket.merchantId,
      };
    }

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
    if (this.ticket && merchantId === this.ticket.merchantId)
      return this.ticket;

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

  // 付款嘗試的特店編號有外鍵；存下金鑰，之後換掉環境變數也還查得到舊交易
  private async saveMerchant({
    creditCheckCode,
    hashIv,
    hashKey,
    merchantId,
  }: EcpayCredentials): Promise<void> {
    const merchant = {
      encryptedHashKey: encryptField(hashKey, 'ecpayMerchant'),
      encryptedHashIv: encryptField(hashIv, 'ecpayMerchant'),
      ...(creditCheckCode && {
        encryptedCreditCheckCode: encryptField(
          creditCheckCode,
          'ecpayMerchant',
        ),
      }),
    };
    await this.db
      .insert(ecpayPaymentMerchant)
      .values({ merchantId, ...merchant })
      .onConflictDoUpdate({
        target: ecpayPaymentMerchant.merchantId,
        set: merchant,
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
