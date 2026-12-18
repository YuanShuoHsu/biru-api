import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { languagesEnum } from './enums.js';
import { order } from './orders.js';
import { user } from './users.js';
import { waitlistTicket } from './waitlist.js';

export const pushSubscriptionAppEnum = pgEnum('push_subscription_app', [
  'storefront',
  'admin',
]);
export type PushSubscriptionApp =
  (typeof pushSubscriptionAppEnum.enumValues)[number];

export const pushSubscription = pgTable(
  'push_subscription',
  {
    id: text('id').primaryKey(),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    lang: languagesEnum('lang').notNull(),
    app: pushSubscriptionAppEnum('app').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('push_subscription_endpoint_unique').on(table.endpoint),
    index('push_subscription_userId_idx').on(table.userId),
  ],
).enableRLS();

export type PushSubscription = typeof pushSubscription.$inferSelect;

export const pushSubscriptionTarget = pgTable(
  'push_subscription_target',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => pushSubscription.id, { onDelete: 'cascade' }),
    orderId: text('order_id').references(() => order.id, {
      onDelete: 'cascade',
    }),
    waitlistTicketId: text('waitlist_ticket_id').references(
      () => waitlistTicket.id,
      { onDelete: 'cascade' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'push_subscription_target_one_target',
      sql`num_nonnulls(${table.orderId}, ${table.waitlistTicketId}) = 1`,
    ),
    uniqueIndex('push_subscription_target_subscription_order_unique').on(
      table.subscriptionId,
      table.orderId,
    ),
    uniqueIndex(
      'push_subscription_target_subscription_waitlist_ticket_unique',
    ).on(table.subscriptionId, table.waitlistTicketId),
    index('push_subscription_target_orderId_idx').on(table.orderId),
    index('push_subscription_target_waitlistTicketId_idx').on(
      table.waitlistTicketId,
    ),
  ],
).enableRLS();

export const pushSubscriptionRelations = relations(
  pushSubscription,
  ({ many }) => ({ targets: many(pushSubscriptionTarget) }),
);

export const pushSubscriptionTargetRelations = relations(
  pushSubscriptionTarget,
  ({ one }) => ({
    subscription: one(pushSubscription, {
      fields: [pushSubscriptionTarget.subscriptionId],
      references: [pushSubscription.id],
    }),
  }),
);
