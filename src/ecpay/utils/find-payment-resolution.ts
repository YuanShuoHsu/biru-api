import { eq } from 'drizzle-orm';

import { organizationPaymentMerchant } from '../../db/schema/ecpay-merchants.js';
import {
  organization,
  organizationOperatingType,
} from '../../db/schema/organizations.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import {
  paymentResolution,
  type PaymentResolution,
} from '../payment-resolution.js';

export const findPaymentResolution = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
): Promise<PaymentResolution> => {
  const [found] = await db
    .select({
      operatingType: organizationOperatingType.operatingType,
      paymentMerchantId: organizationPaymentMerchant.paymentMerchantId,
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
    .where(eq(organization.id, organizationId));

  return paymentResolution(
    found?.operatingType ?? 'unclassified',
    !!found?.paymentMerchantId,
  );
};
