import { sql } from 'drizzle-orm';
import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { order } from './orders.js';
import { organization } from './organizations.js';
import { printJobStatusEnum } from './printers.js';

export const orderDetailPrintJob = pgTable(
  'order_detail_print_job',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    status: printJobStatusEnum('status').notNull().default('queued'),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at'),
    finishedAt: timestamp('finished_at'),
    ...timestamps,
  },
  (table) => [
    index('orderDetailPrintJob_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    // 連按幾次只印一張
    uniqueIndex('orderDetailPrintJob_inFlight_idx')
      .on(table.orderId)
      .where(sql`${table.status} in ('queued', 'sent')`),
  ],
).enableRLS();
