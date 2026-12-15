import { sql } from 'drizzle-orm';
import { check, date, pgTable, text } from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';

// 不放進 organization：那張表整列會被公開查詢回傳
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
    merchantId: text('merchant_id'),
    encryptedHashKey: text('encrypted_hash_key'),
    encryptedHashIv: text('encrypted_hash_iv'),
    ...timestamps,
  },
  (table) => [
    check(
      'organization_invoice_setting_tax_id_format',
      sql`${table.taxId} ~ '^[0-9]{8}$'`,
    ),
    check(
      'organization_invoice_setting_merchant_complete',
      sql`(${table.merchantId} is null) = (${table.encryptedHashKey} is null) and (${table.merchantId} is null) = (${table.encryptedHashIv} is null)`,
    ),
  ],
);

// 不放進 organization：那張表整列會被公開查詢回傳
export const organizationPaymentMerchant = pgTable(
  'organization_payment_merchant',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    merchantId: text('merchant_id').notNull(),
    encryptedHashKey: text('encrypted_hash_key').notNull(),
    encryptedHashIv: text('encrypted_hash_iv').notNull(),
    ...timestamps,
  },
);
