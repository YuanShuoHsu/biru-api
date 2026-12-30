import { index, pgEnum, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { user } from './users.js';

export const memberTierEnum = pgEnum('member_tier', [
  'starter',
  'bronze',
  'silver',
  'gold',
]);
export type MemberTier = (typeof memberTierEnum.enumValues)[number];

export const memberTierChangeReasonEnum = pgEnum('member_tier_change_reason', [
  'qualified',
  'expired',
  'refund',
  'retained',
]);
export type MemberTierChangeReason =
  (typeof memberTierChangeReasonEnum.enumValues)[number];

export const memberTierStatus = pgTable(
  'member_tier_status',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    tier: memberTierEnum('tier').notNull(),
    qualifiedAt: timestamp('qualified_at').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    retentionRemindedAt: timestamp('retention_reminded_at'),
    ...timestamps,
  },
  (table) => [index('memberTierStatus_expiresAt_idx').on(table.expiresAt)],
).enableRLS();

export type MemberTierStatus = typeof memberTierStatus.$inferSelect;

export const memberTierHistory = pgTable(
  'member_tier_history',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    fromTier: memberTierEnum('from_tier').notNull(),
    toTier: memberTierEnum('to_tier').notNull(),
    reason: memberTierChangeReasonEnum('reason').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    notifiedAt: timestamp('notified_at'),
  },
  (table) => [
    index('memberTierHistory_userId_createdAt_idx').on(
      table.userId,
      table.createdAt,
    ),
  ],
).enableRLS();
