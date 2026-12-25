import { sql } from 'drizzle-orm';
import { check, date, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';

export const ecpayInvoiceMerchant = pgTable('ecpay_invoice_merchant', {
  merchantId: text('merchant_id').primaryKey(),
  encryptedHashKey: text('encrypted_hash_key').notNull(),
  encryptedHashIv: text('encrypted_hash_iv').notNull(),
  ...timestamps,
}).enableRLS();

export const organizationInvoiceSetting = pgTable(
  'organization_invoice_setting',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    taxId: text('tax_id'),
    taxSuspendedFrom: date('tax_suspended_from'),
    taxResumedOn: date('tax_resumed_on'),
    taxDeregisteredOn: date('tax_deregistered_on'),
    invoiceMerchantId: text('invoice_merchant_id').references(
      () => ecpayInvoiceMerchant.merchantId,
    ),
    invoiceCredentialsUpdatedAt: timestamp('invoice_credentials_updated_at'),
    ...timestamps,
  },
  (table) => [
    check(
      'organization_invoice_setting_tax_id_format',
      sql`${table.taxId} ~ '^[0-9]{8}$'`,
    ),
    check(
      'organization_invoice_setting_merchant_complete',
      sql`(${table.invoiceMerchantId} is null) = (${table.invoiceCredentialsUpdatedAt} is null)`,
    ),
  ],
).enableRLS();

export const ecpayPaymentMerchant = pgTable('ecpay_payment_merchant', {
  merchantId: text('merchant_id').primaryKey(),
  encryptedHashKey: text('encrypted_hash_key').notNull(),
  encryptedHashIv: text('encrypted_hash_iv').notNull(),
  encryptedCreditCheckCode: text('encrypted_credit_check_code'),
  ...timestamps,
}).enableRLS();

export const organizationPaymentMerchant = pgTable(
  'organization_payment_merchant',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    paymentMerchantId: text('payment_merchant_id')
      .notNull()
      .references(() => ecpayPaymentMerchant.merchantId),
    paymentCredentialsUpdatedAt: timestamp(
      'payment_credentials_updated_at',
    ).notNull(),
    ...timestamps,
  },
).enableRLS();
