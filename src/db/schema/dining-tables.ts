import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';

export const diningTable = pgTable(
  'dining_table',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    tableNumber: integer('table_number').notNull(),
    minPartySize: integer('min_party_size').notNull(),
    maxPartySize: integer('max_party_size').notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('diningTable_organizationId_tableNumber_idx').on(
      table.organizationId,
      table.tableNumber,
    ),
    check('dining_table_number_positive', sql`${table.tableNumber} >= 1`),
    check(
      'dining_table_party_size_range',
      sql`${table.minPartySize} between 1 and ${table.maxPartySize}`,
    ),
  ],
).enableRLS();

export type DiningTable = typeof diningTable.$inferSelect;

export const diningTableCombination = pgTable(
  'dining_table_combination',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    tableNumbers: integer('table_numbers').array().notNull(),
    ...timestamps,
  },
  (table) => [
    // 桌號一律由小到大存，同一組桌才擋得住重複
    uniqueIndex('diningTableCombination_organizationId_tableNumbers_idx').on(
      table.organizationId,
      table.tableNumbers,
    ),
    check(
      'dining_table_combination_size',
      sql`cardinality(${table.tableNumbers}) >= 2`,
    ),
  ],
).enableRLS();

export type DiningTableCombination = typeof diningTableCombination.$inferSelect;
