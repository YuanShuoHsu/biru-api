import { asc, eq, getTableColumns } from 'drizzle-orm';

import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { decryptField } from '../../common/utils/field-encryption.js';
import {
  ecpayInvoiceMerchant,
  organizationInvoiceSetting,
} from '../../db/schema/ecpay-merchants.js';
import { organization } from '../../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../../drizzle/drizzle.module.js';

import { getEcpayMode } from '../ecpay.config.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

export interface InvoiceMerchant {
  credentials: EcpayCredentials;
  storeMerchantId: string | null;
}

export interface InvoiceMerchantInUse extends InvoiceMerchant {
  stores: { closedAt: Date | null; id: string; name: string }[];
}

@Injectable()
export class EcpayInvoiceMerchantService {
  private readonly test: EcpayCredentials | null;

  constructor(
    configService: ConfigService,
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
  ) {
    // 每間門市各自申報營業稅，正式環境沒有共用的發票特店
    // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340080&flno=38
    this.test =
      getEcpayMode(configService) === 'Test'
        ? {
            merchantId: configService.getOrThrow('ECPAY_INVOICE_MERCHANT_ID'),
            hashKey: configService.getOrThrow('ECPAY_INVOICE_HASH_KEY'),
            hashIv: configService.getOrThrow('ECPAY_INVOICE_HASH_IV'),
          }
        : null;
  }

  async forStore(organizationId: string): Promise<InvoiceMerchant | null> {
    if (this.test) return { credentials: this.test, storeMerchantId: null };

    const [merchant] = await this.db
      .select(getTableColumns(ecpayInvoiceMerchant))
      .from(organizationInvoiceSetting)
      .innerJoin(
        ecpayInvoiceMerchant,
        eq(
          ecpayInvoiceMerchant.merchantId,
          organizationInvoiceSetting.invoiceMerchantId,
        ),
      )
      .where(eq(organizationInvoiceSetting.organizationId, organizationId));

    return merchant ? this.toInvoiceMerchant(merchant) : null;
  }

  async get(merchantId: string | null): Promise<EcpayCredentials> {
    if (this.test) return this.test;

    const merchant =
      merchantId === null
        ? undefined
        : await this.db.query.ecpayInvoiceMerchant.findFirst({
            where: eq(ecpayInvoiceMerchant.merchantId, merchantId),
          });
    if (!merchant)
      throw new Error(
        `找不到綠界發票特店 ${merchantId ?? '（未記錄）'} 的金鑰`,
      );

    return this.toInvoiceMerchant(merchant).credentials;
  }

  async listInUse(): Promise<InvoiceMerchantInUse[]> {
    const store = {
      closedAt: organization.closedAt,
      id: organization.id,
      name: organization.name,
    };

    if (this.test) {
      const stores = await this.db
        .select(store)
        .from(organization)
        .orderBy(asc(organization.id));

      return [{ credentials: this.test, storeMerchantId: null, stores }];
    }

    const rows = await this.db
      .select({ merchant: getTableColumns(ecpayInvoiceMerchant), store })
      .from(organizationInvoiceSetting)
      .innerJoin(
        ecpayInvoiceMerchant,
        eq(
          ecpayInvoiceMerchant.merchantId,
          organizationInvoiceSetting.invoiceMerchantId,
        ),
      )
      .innerJoin(
        organization,
        eq(organization.id, organizationInvoiceSetting.organizationId),
      )
      .orderBy(asc(ecpayInvoiceMerchant.merchantId), asc(organization.id));

    const merchants = new Map<string, InvoiceMerchantInUse>();
    for (const { merchant, store } of rows) {
      const found = merchants.get(merchant.merchantId);
      if (found) found.stores.push(store);
      else
        merchants.set(merchant.merchantId, {
          ...this.toInvoiceMerchant(merchant),
          stores: [store],
        });
    }

    return [...merchants.values()];
  }

  private toInvoiceMerchant({
    encryptedHashIv,
    encryptedHashKey,
    merchantId,
  }: typeof ecpayInvoiceMerchant.$inferSelect): InvoiceMerchant {
    return {
      credentials: {
        merchantId,
        hashKey: decryptField(encryptedHashKey, 'ecpayMerchant'),
        hashIv: decryptField(encryptedHashIv, 'ecpayMerchant'),
      },
      storeMerchantId: merchantId,
    };
  }
}
