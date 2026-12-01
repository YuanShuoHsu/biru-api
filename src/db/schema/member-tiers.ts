import { sql } from 'drizzle-orm';
import {
  check,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { type LocalizedText } from './enums.js';

export const memberTier = pgTable(
  'member_tier',
  {
    id: text('id').primaryKey(),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    threshold: numeric('threshold', { precision: 10, scale: 2 }).notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('memberTier_threshold_uidx').on(table.threshold),
    check('member_tier_threshold_positive', sql`${table.threshold} > 0`),
  ],
);

export type MemberTier = typeof memberTier.$inferSelect;
