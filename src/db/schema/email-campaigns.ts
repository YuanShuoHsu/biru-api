import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import type { LocalizedText } from './enums.js';
import { user } from './users.js';

export const emailCampaignStatusEnum = pgEnum('email_campaign_status', [
  'draft',
  'scheduled',
  'sending',
  'completed',
  'cancelled',
]);
export type EmailCampaignStatus =
  (typeof emailCampaignStatusEnum.enumValues)[number];

export const emailCampaignDeliveryStatusEnum = pgEnum(
  'email_campaign_delivery_status',
  ['pending', 'sending', 'sent', 'skipped', 'failed'],
);

export const emailCampaign = pgTable(
  'email_campaign',
  {
    id: text('id').primaryKey(),
    subject: jsonb('subject').notNull().$type<LocalizedText>(),
    body: jsonb('body').notNull().$type<LocalizedText>(),
    actionLabel: jsonb('action_label').$type<LocalizedText>(),
    actionPath: text('action_path'),
    status: emailCampaignStatusEnum('status').notNull().default('draft'),
    scheduledAt: timestamp('scheduled_at'),
    endedAt: timestamp('ended_at'),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    index('emailCampaign_status_scheduledAt_idx').on(
      table.status,
      table.scheduledAt,
    ),
    check(
      'email_campaign_action',
      sql`(${table.actionLabel} is null) = (${table.actionPath} is null)`,
    ),
    check(
      'email_campaign_scheduled_at',
      sql`(${table.status} = 'draft') = (${table.scheduledAt} is null)`,
    ),
  ],
).enableRLS();

export type EmailCampaign = typeof emailCampaign.$inferSelect;

export const emailCampaignDelivery = pgTable(
  'email_campaign_delivery',
  {
    id: text('id').primaryKey(),
    emailCampaignId: text('email_campaign_id')
      .notNull()
      .references(() => emailCampaign.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    status: emailCampaignDeliveryStatusEnum('status')
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    claimedAt: timestamp('claimed_at'),
  },
  (table) => [
    uniqueIndex('emailCampaignDelivery_emailCampaignId_userId_unique').on(
      table.emailCampaignId,
      table.userId,
    ),
    index('emailCampaignDelivery_userId_idx').on(table.userId),
    index('emailCampaignDelivery_claimedAt_idx').on(table.claimedAt),
  ],
).enableRLS();
