import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { order, orderItem } from './orders.js';
import { organization } from './organizations.js';
import { printCopyEnum, printJobStatusEnum } from './printers.js';

export const orderLabelSetting = pgTable('order_label_setting', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  autoPrint: boolean('auto_print').notNull(),
  widthMm: integer('width_mm').notNull(),
  heightMm: integer('height_mm').notNull(),
  ...timestamps,
}).enableRLS();

export const orderLabelJob = pgTable(
  'order_label_job',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'cascade' }),
    orderItemId: text('order_item_id')
      .notNull()
      .references(() => orderItem.id, { onDelete: 'cascade' }),
    // 0 是品項本身，n 是第 n 個加購或套餐選項
    part: integer('part').notNull(),
    unit: integer('unit').notNull(),
    copy: printCopyEnum('copy').notNull(),
    status: printJobStatusEnum('status').notNull().default('queued'),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at'),
    finishedAt: timestamp('finished_at'),
    ...timestamps,
  },
  (table) => [
    index('orderLabelJob_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    index('orderLabelJob_orderId_idx').on(table.orderId),
    uniqueIndex('orderLabelJob_original_idx')
      .on(table.orderItemId, table.part, table.unit)
      .where(sql`${table.copy} = 'original'`),
    uniqueIndex('orderLabelJob_reprint_inFlight_idx')
      .on(table.orderItemId, table.part, table.unit)
      .where(
        sql`${table.copy} = 'reprint' and ${table.status} in ('queued', 'sent')`,
      ),
  ],
).enableRLS();

export type OrderLabelSetting = typeof orderLabelSetting.$inferSelect;
export type OrderLabelJob = typeof orderLabelJob.$inferSelect;
