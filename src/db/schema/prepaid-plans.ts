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
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

import { catalogItem } from './catalog.js';
import { timestamps } from './columns.helpers.js';
import type { LocalizedText } from './enums.js';
import { order, orderItem } from './orders.js';
import { organization } from './organizations.js';
import { refund } from './refunds.js';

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

export const PREPAID_SETTING_ID = 'brand';

export const prepaidSetting = pgTable(
  'prepaid_setting',
  {
    id: text('id').primaryKey().default(PREPAID_SETTING_ID),
    invoiceOrganizationId: text('invoice_organization_id').references(
      () => organization.id,
      { onDelete: 'set null' },
    ),
    ...timestamps,
  },
  (table) => [
    index('prepaidSetting_invoiceOrganizationId_idx').on(
      table.invoiceOrganizationId,
    ),
    check('prepaid_setting_single_row', sql`${table.id} = 'brand'`),
  ],
).enableRLS();

export type PrepaidSetting = typeof prepaidSetting.$inferSelect;

export const prepaidPurchase = pgTable(
  'prepaid_purchase',
  {
    orderId: text('order_id')
      .primaryKey()
      .references(() => order.id, { onDelete: 'restrict' }),
    setQuantity: integer('set_quantity').notNull().default(1),
    giftQuantity: integer('gift_quantity').notNull(),
    issueRequestedAt: timestamp('issue_requested_at'),
    issueCheckedAt: timestamp('issue_checked_at'),
    issueError: text('issue_error'),
    issuedAt: timestamp('issued_at'),
    escrowExpiresOn: date('escrow_expires_on'),
    // 綠界發行不出來而改刷退整筆款項的退款，有值就不再送出發行
    refundId: text('refund_id').references(() => refund.id, {
      onDelete: 'set null',
    }),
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
  'replacement',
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
    // 一次買多組時各組分開退券，退一組只讓那一組的贈送券失效
    setNumber: integer('set_number').notNull().default(1),
    type: prepaidTicketTypeEnum('type').notNull(),
    status: prepaidTicketStatusEnum('status').notNull().default('unused'),
    // 只有付費的券經過綠界，其他沒有券號與核銷代碼
    ticketNo: text('ticket_no').unique(),
    writeOffNo: text('write_off_no'),
    // 核銷隔天才取消，綠界不能還原，改補一張給客人
    replacesTicketId: text('replaces_ticket_id')
      .unique()
      .references((): AnyPgColumn => prepaidTicket.id, {
        onDelete: 'restrict',
      }),
    // 下單就保留這張券，餐點可取時才核銷
    redemptionItemId: text('redemption_item_id').references(
      () => orderItem.id,
      { onDelete: 'restrict' },
    ),
    ownCupCouponQuantity: integer('own_cup_coupon_quantity')
      .notNull()
      .default(0),
    redeemRequestedAt: timestamp('redeem_requested_at'),
    redeemedAt: timestamp('redeemed_at'),
    reversalRequestedAt: timestamp('reversal_requested_at'),
    settleCheckedAt: timestamp('settle_checked_at'),
    settleError: text('settle_error'),
    // 有值就不能再兌換；退款沒成立而刪除時自動恢復
    refundId: text('refund_id').references(() => refund.id, {
      onDelete: 'set null',
    }),
    refundRequestedAt: timestamp('refund_requested_at'),
    ...timestamps,
  },
  (table) => [
    index('prepaidTicket_orderId_idx').on(table.orderId),
    index('prepaidTicket_redemptionItemId_idx')
      .on(table.redemptionItemId)
      .where(sql`${table.redemptionItemId} is not null`),
    index('prepaidTicket_refundId_idx')
      .on(table.refundId)
      .where(sql`${table.refundId} is not null`),
    index('prepaidTicket_unsettled_idx')
      .on(table.settleCheckedAt)
      .where(
        sql`${table.redemptionItemId} is not null and (${table.redeemedAt} is null or ${table.reversalRequestedAt} is not null)`,
      ),
  ],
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
