import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { kitchenStation } from './kitchen-stations.js';
import { organization } from './organizations.js';

export const printerPurposeEnum = pgEnum('printer_purpose', [
  'invoice',
  'label',
]);
export type PrinterPurpose = (typeof printerPurposeEnum.enumValues)[number];

export const printCopyEnum = pgEnum('print_copy', ['original', 'reprint']);
export type PrintCopy = (typeof printCopyEnum.enumValues)[number];

export const printJobStatusEnum = pgEnum('print_job_status', [
  'queued',
  'sent',
  'printed',
  'unknown',
  'cancelled',
]);
export type PrintJobStatus = (typeof printJobStatusEnum.enumValues)[number];

export const printer = pgTable(
  'printer',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    purpose: printerPurposeEnum('purpose').notNull(),
    // name、kitchenStationId 留給一店多台標籤機（#696）；isDefault 只有標籤機為 true
    name: text('name'),
    isDefault: boolean('is_default').notNull().default(false),
    kitchenStationId: text('kitchen_station_id').references(
      () => kitchenStation.id,
      { onDelete: 'set null' },
    ),
    username: text('username').notNull().unique(),
    digestHa1: text('digest_ha1').notNull(),
    digestNonce: text('digest_nonce'),
    digestNc: integer('digest_nc'),
    lastSeenAt: timestamp('last_seen_at'),
    pollGapsMs: integer('poll_gaps_ms').array(),
    statusCode: text('status_code'),
    offlineNotifiedAt: timestamp('offline_notified_at'),
    ...timestamps,
  },
  (table) => [
    index('printer_organizationId_idx').on(table.organizationId),
    uniqueIndex('printer_organizationId_invoice_idx')
      .on(table.organizationId)
      .where(sql`${table.purpose} = 'invoice'`),
    uniqueIndex('printer_organizationId_default_idx')
      .on(table.organizationId)
      .where(sql`${table.isDefault}`),
    index('printer_kitchenStationId_idx').on(table.kitchenStationId),
  ],
).enableRLS();

export type Printer = typeof printer.$inferSelect;
