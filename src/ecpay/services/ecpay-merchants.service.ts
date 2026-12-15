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
import type { TaxRegistrationDto } from '../dto/tax-registration.dto.js';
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
        paymentMerchantId: organizationPaymentMerchant.paymentMerchantId,
        invoiceMerchantId: organizationInvoiceSetting.invoiceMerchantId,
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

    const credentials = {
      encryptedHashKey: encryptField(hashKey, 'ecpayMerchant'),
      encryptedHashIv: encryptField(hashIv, 'ecpayMerchant'),
    };
    const updatedAt = new Date();
    if (kind === 'payment') {
      const merchant = {
        paymentMerchantId: merchantId,
        ...credentials,
        paymentCredentialsUpdatedAt: updatedAt,
      };
      await this.db
        .insert(organizationPaymentMerchant)
        .values({ organizationId, ...merchant })
        .onConflictDoUpdate({
          target: organizationPaymentMerchant.organizationId,
          set: merchant,
        });
    } else {
      const merchant = {
        invoiceMerchantId: merchantId,
        ...credentials,
        invoiceCredentialsUpdatedAt: updatedAt,
      };
      await this.db
        .insert(organizationInvoiceSetting)
        .values({ organizationId, ...merchant })
        .onConflictDoUpdate({
          target: organizationInvoiceSetting.organizationId,
          set: merchant,
        });
    }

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
          invoiceMerchantId: null,
          encryptedHashKey: null,
          encryptedHashIv: null,
          invoiceCredentialsUpdatedAt: null,
        })
        .where(eq(organizationInvoiceSetting.organizationId, organizationId));

    return this.merchants(organizationId);
  }

  async taxRegistration(organizationId: string): Promise<TaxRegistrationDto> {
    const found = await this.db.query.organizationInvoiceSetting.findFirst({
      where: eq(organizationInvoiceSetting.organizationId, organizationId),
      columns: {
        taxId: true,
        taxSuspendedFrom: true,
        taxResumedOn: true,
        taxDeregisteredOn: true,
      },
    });

    return (
      found ?? {
        taxId: null,
        taxSuspendedFrom: null,
        taxResumedOn: null,
        taxDeregisteredOn: null,
      }
    );
  }

  async setTaxRegistration(
    organizationId: string,
    {
      taxId,
      taxSuspendedFrom,
      taxResumedOn,
      taxDeregisteredOn,
    }: TaxRegistrationDto,
  ): Promise<TaxRegistrationDto> {
    const registration = {
      taxId,
      taxSuspendedFrom,
      taxResumedOn,
      taxDeregisteredOn,
    };
    await this.db
      .insert(organizationInvoiceSetting)
      .values({ organizationId, ...registration })
      .onConflictDoUpdate({
        target: organizationInvoiceSetting.organizationId,
        set: registration,
      });

    return registration;
  }
}
