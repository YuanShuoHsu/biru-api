import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';
import { printJobStatusEnum } from './printers.js';
import { user } from './users.js';

export const manualPrintJob = pgTable(
  'manual_print_job',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    copies: integer('copies').notNull(),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    status: printJobStatusEnum('status').notNull().default('queued'),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at'),
    finishedAt: timestamp('finished_at'),
    ...timestamps,
  },
  (table) => [
    index('manualPrintJob_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    index('manualPrintJob_createdBy_idx').on(table.createdBy),
  ],
).enableRLS();
