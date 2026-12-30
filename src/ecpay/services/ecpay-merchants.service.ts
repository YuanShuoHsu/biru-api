import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { eq } from 'drizzle-orm';

import { encryptField } from '../../common/utils/field-encryption.js';
import { currentI18n } from '../../common/utils/i18n-literal-args.js';
import { organizationNotFoundError } from '../../common/utils/organizations.js';
import {
  ecpayInvoiceMerchant,
  ecpayPaymentMerchant,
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

const brandMerchantNotAllowedError = () =>
  new BadRequestException({
    error: 'Bad Request',
    code: 'brandMerchantNotAllowed',
    message:
      currentI18n()?.t('common.exceptions.brandMerchantNotAllowed') ??
      'brandMerchantNotAllowed',
  });

@Injectable()
export class EcpayMerchantsService {
  private readonly brandPaymentMerchantIds: (string | undefined)[];

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    configService: ConfigService,
  ) {
    this.brandPaymentMerchantIds = [
      configService.getOrThrow('ECPAY_BASE_MERCHANT_ID'),
      configService.get('ECPAY_TICKET_MERCHANT_ID'),
    ];
  }

  async merchants(organizationId: string): Promise<EcpayMerchantsResponseDto> {
    const [found] = await this.db
      .select({
        operatingType: organizationOperatingType.operatingType,
        paymentMerchantId: organizationPaymentMerchant.paymentMerchantId,
        encryptedCreditCheckCode: ecpayPaymentMerchant.encryptedCreditCheckCode,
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
        ecpayPaymentMerchant,
        eq(
          ecpayPaymentMerchant.merchantId,
          organizationPaymentMerchant.paymentMerchantId,
        ),
      )
      .leftJoin(
        organizationInvoiceSetting,
        eq(organizationInvoiceSetting.organizationId, organization.id),
      )
      .where(eq(organization.id, organizationId));
    if (!found) throw organizationNotFoundError();

    return {
      payment: {
        ...merchantStatus(found.paymentMerchantId),
        creditCheckCodeConfigured: found.encryptedCreditCheckCode !== null,
      },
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
    { creditCheckCode, merchantId, hashKey, hashIv }: UpdateEcpayMerchantDto,
  ): Promise<EcpayMerchantsResponseDto> {
    const found = await this.db.query.organization.findFirst({
      where: eq(organization.id, organizationId),
      columns: { id: true },
    });
    if (!found) throw organizationNotFoundError();
    if (kind === 'payment' && this.brandPaymentMerchantIds.includes(merchantId))
      throw brandMerchantNotAllowedError();

    const credentials = {
      encryptedHashKey: encryptField(hashKey, 'ecpayMerchant'),
      encryptedHashIv: encryptField(hashIv, 'ecpayMerchant'),
    };
    const updatedAt = new Date();
    if (kind === 'payment') {
      const merchant = {
        ...credentials,
        // 沒帶就沿用原本的
        ...(creditCheckCode && {
          encryptedCreditCheckCode: encryptField(
            creditCheckCode,
            'ecpayMerchant',
          ),
        }),
      };
      const setting = {
        paymentMerchantId: merchantId,
        paymentCredentialsUpdatedAt: updatedAt,
      };
      await this.db.transaction(async (tx) => {
        await tx
          .insert(ecpayPaymentMerchant)
          .values({ merchantId, ...merchant })
          .onConflictDoUpdate({
            target: ecpayPaymentMerchant.merchantId,
            set: merchant,
          });
        await tx
          .insert(organizationPaymentMerchant)
          .values({ organizationId, ...setting })
          .onConflictDoUpdate({
            target: organizationPaymentMerchant.organizationId,
            set: setting,
          });
      });
    } else {
      const setting = {
        invoiceMerchantId: merchantId,
        invoiceCredentialsUpdatedAt: updatedAt,
      };
      await this.db.transaction(async (tx) => {
        await tx
          .insert(ecpayInvoiceMerchant)
          .values({ merchantId, ...credentials })
          .onConflictDoUpdate({
            target: ecpayInvoiceMerchant.merchantId,
            set: credentials,
          });
        await tx
          .insert(organizationInvoiceSetting)
          .values({ organizationId, ...setting })
          .onConflictDoUpdate({
            target: organizationInvoiceSetting.organizationId,
            set: setting,
          });
      });
    }

    return this.merchants(organizationId);
  }

  async removeMerchant(
    organizationId: string,
    kind: EcpayMerchantKind,
  ): Promise<EcpayMerchantsResponseDto> {
    // 金鑰留在 ecpay_payment_merchant 與 ecpay_invoice_merchant，之前收的款才退得了，開過的發票才作廢、折讓得了
    if (kind === 'payment')
      await this.db
        .delete(organizationPaymentMerchant)
        .where(eq(organizationPaymentMerchant.organizationId, organizationId));
    else
      await this.db
        .update(organizationInvoiceSetting)
        .set({
          invoiceMerchantId: null,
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
