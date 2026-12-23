import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { catalogItem } from './catalog.js';
import { timestamps } from './columns.helpers.js';
import type { LocalizedText } from './enums.js';
import { order } from './orders.js';

export const prepaidPlan = pgTable(
  'prepaid_plan',
  {
    id: text('id').primaryKey(),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    catalogItemId: text('catalog_item_id')
      .notNull()
      .references(() => catalogItem.id, { onDelete: 'restrict' }),
    paidQuantity: integer('paid_quantity').notNull(),
    giftQuantity: integer('gift_quantity').notNull().default(0),
    unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (table) => [
    index('prepaidPlan_catalogItemId_idx').on(table.catalogItemId),
    // 綠界一張訂單最多發行 100 張
    check(
      'prepaidPlan_paid_quantity',
      sql`${table.paidQuantity} BETWEEN 1 AND 100`,
    ),
    check('prepaidPlan_gift_quantity', sql`${table.giftQuantity} >= 0`),
    check(
      'prepaidPlan_unit_price',
      sql`${table.unitPrice} >= 1 AND ${table.unitPrice} = trunc(${table.unitPrice})`,
    ),
  ],
).enableRLS();

export type PrepaidPlan = typeof prepaidPlan.$inferSelect;

export const prepaidPurchase = pgTable(
  'prepaid_purchase',
  {
    orderId: text('order_id')
      .primaryKey()
      .references(() => order.id, { onDelete: 'restrict' }),
    giftQuantity: integer('gift_quantity').notNull(),
    issueRequestedAt: timestamp('issue_requested_at'),
    issueCheckedAt: timestamp('issue_checked_at'),
    issueError: text('issue_error'),
    issuedAt: timestamp('issued_at'),
    escrowExpiresOn: date('escrow_expires_on'),
    ...timestamps,
  },
  (table) => [
    index('prepaidPurchase_unissued_idx')
      .on(table.issueCheckedAt)
      .where(sql`${table.issuedAt} is null`),
  ],
).enableRLS();

export type PrepaidPurchase = typeof prepaidPurchase.$inferSelect;

export const prepaidTicketTypeEnum = pgEnum('prepaid_ticket_type', [
  'paid',
  'gift',
]);
export type PrepaidTicketType =
  (typeof prepaidTicketTypeEnum.enumValues)[number];

export const prepaidTicketStatusEnum = pgEnum('prepaid_ticket_status', [
  'unused',
  'redeemed',
  'refunded',
  'invalid',
]);
export type PrepaidTicketStatus =
  (typeof prepaidTicketStatusEnum.enumValues)[number];

export const prepaidTicket = pgTable(
  'prepaid_ticket',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => prepaidPurchase.orderId, { onDelete: 'restrict' }),
    type: prepaidTicketTypeEnum('type').notNull(),
    status: prepaidTicketStatusEnum('status').notNull().default('unused'),
    // 贈送的券不經過綠界，沒有券號與核銷代碼
    ticketNo: text('ticket_no').unique(),
    writeOffNo: text('write_off_no'),
    ...timestamps,
  },
  (table) => [index('prepaidTicket_orderId_idx').on(table.orderId)],
).enableRLS();

export type PrepaidTicket = typeof prepaidTicket.$inferSelect;

export const prepaidPlanRelations = relations(prepaidPlan, ({ one }) => ({
  catalogItem: one(catalogItem, {
    fields: [prepaidPlan.catalogItemId],
    references: [catalogItem.id],
  }),
}));

export const prepaidPurchaseRelations = relations(
  prepaidPurchase,
  ({ many, one }) => ({
    order: one(order, {
      fields: [prepaidPurchase.orderId],
      references: [order.id],
    }),
    tickets: many(prepaidTicket),
  }),
);

export const prepaidTicketRelations = relations(prepaidTicket, ({ one }) => ({
  purchase: one(prepaidPurchase, {
    fields: [prepaidTicket.orderId],
    references: [prepaidPurchase.orderId],
  }),
}));
