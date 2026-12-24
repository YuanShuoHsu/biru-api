import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { languagesEnum } from './enums.js';
import { organization } from './organizations.js';
import { printJobStatusEnum } from './printers.js';

export const qrCardEnum = pgEnum('qr_card', [
  'dineIn',
  'counter',
  'driveThru',
  'waitlist',
]);

export const qrCardPrintJob = pgTable(
  'qr_card_print_job',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    card: qrCardEnum('card').notNull(),
    tableNumber: integer('table_number'),
    lang: languagesEnum('lang').notNull(),
    status: printJobStatusEnum('status').notNull().default('queued'),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at'),
    finishedAt: timestamp('finished_at'),
    ...timestamps,
  },
  (table) => [
    check(
      'qrCardPrintJob_tableNumber_check',
      sql`(${table.card} = 'dineIn') = (${table.tableNumber} is not null)`,
    ),
    index('qrCardPrintJob_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    // 連按幾次每張只印一次
    uniqueIndex('qrCardPrintJob_inFlight_table_idx')
      .on(table.organizationId, table.lang, table.tableNumber)
      .where(
        sql`${table.card} = 'dineIn' and ${table.status} in ('queued', 'sent')`,
      ),
    uniqueIndex('qrCardPrintJob_inFlight_card_idx')
      .on(table.organizationId, table.lang, table.card)
      .where(
        sql`${table.card} <> 'dineIn' and ${table.status} in ('queued', 'sent')`,
      ),
  ],
).enableRLS();
