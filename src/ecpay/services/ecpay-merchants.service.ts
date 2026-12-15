import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';

import { encryptField } from '../../common/utils/field-encryption.js';
import { organizationNotFoundError } from '../../common/utils/organizations.js';
import {
  organizationInvoiceSetting,
  organizationPaymentMerchant,
} from '../../db/schema/ecpay-merchants.js';
import {
  organization,
  organizationOperatingType,
} from '../../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../../drizzle/drizzle.module.js';

import type {
  EcpayMerchantKind,
  EcpayMerchantsResponseDto,
  UpdateEcpayMerchantDto,
} from '../dto/ecpay-merchants.dto.js';
import { paymentResolution } from '../payment-resolution.js';

const merchantStatus = (merchantId: string | null) => ({
  configured: merchantId !== null,
  merchantId,
});

@Injectable()
export class EcpayMerchantsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async merchants(organizationId: string): Promise<EcpayMerchantsResponseDto> {
    const [found] = await this.db
      .select({
        operatingType: organizationOperatingType.operatingType,
        paymentMerchantId: organizationPaymentMerchant.merchantId,
        invoiceMerchantId: organizationInvoiceSetting.merchantId,
      })
      .from(organization)
      .leftJoin(
        organizationOperatingType,
        eq(organizationOperatingType.organizationId, organization.id),
      )
      .leftJoin(
        organizationPaymentMerchant,
        eq(organizationPaymentMerchant.organizationId, organization.id),
      )
      .leftJoin(
        organizationInvoiceSetting,
        eq(organizationInvoiceSetting.organizationId, organization.id),
      )
      .where(eq(organization.id, organizationId));
    if (!found) throw organizationNotFoundError();

    return {
      payment: merchantStatus(found.paymentMerchantId),
      invoice: merchantStatus(found.invoiceMerchantId),
      paymentResolution: paymentResolution(
        found.operatingType ?? 'unclassified',
        found.paymentMerchantId !== null,
      ),
    };
  }

  async setMerchant(
    organizationId: string,
    kind: EcpayMerchantKind,
    { merchantId, hashKey, hashIv }: UpdateEcpayMerchantDto,
  ): Promise<EcpayMerchantsResponseDto> {
    const found = await this.db.query.organization.findFirst({
      where: eq(organization.id, organizationId),
      columns: { id: true },
    });
    if (!found) throw organizationNotFoundError();

    const merchant = {
      merchantId,
      encryptedHashKey: encryptField(hashKey, 'ecpayMerchant'),
      encryptedHashIv: encryptField(hashIv, 'ecpayMerchant'),
    };
    const table =
      kind === 'payment'
        ? organizationPaymentMerchant
        : organizationInvoiceSetting;
    await this.db
      .insert(table)
      .values({ organizationId, ...merchant })
      .onConflictDoUpdate({ target: table.organizationId, set: merchant });

    return this.merchants(organizationId);
  }

  async removeMerchant(
    organizationId: string,
    kind: EcpayMerchantKind,
  ): Promise<EcpayMerchantsResponseDto> {
    if (kind === 'payment')
      await this.db
        .delete(organizationPaymentMerchant)
        .where(eq(organizationPaymentMerchant.organizationId, organizationId));
    else
      await this.db
        .update(organizationInvoiceSetting)
        .set({
          merchantId: null,
          encryptedHashKey: null,
          encryptedHashIv: null,
        })
        .where(eq(organizationInvoiceSetting.organizationId, organizationId));

    return this.merchants(organizationId);
  }
}
