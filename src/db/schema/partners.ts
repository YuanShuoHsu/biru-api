import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { coupon } from './coupons.js';
import { order } from './orders.js';
import { user } from './users.js';

export const partnerCommissionTypeEnum = pgEnum('partner_commission_type', [
  'fixed',
  'percentage',
]);
export type PartnerCommissionType =
  (typeof partnerCommissionTypeEnum.enumValues)[number];

export const partnerCommissionPlan = pgTable(
  'partner_commission_plan',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    commissionType: partnerCommissionTypeEnum('commission_type').notNull(),
    // 0 = 只追蹤成效
    commissionValue: numeric('commission_value', {
      precision: 10,
      scale: 2,
    }).notNull(),
    // 新客訂單的分潤；null = 和其他訂單相同
    newCustomerCommissionValue: numeric('new_customer_commission_value', {
      precision: 10,
      scale: 2,
    }),
    ...timestamps,
  },
  (table) => [
    check(
      'partner_commission_plan_not_negative',
      sql`${table.commissionValue} >= 0 AND ${table.newCustomerCommissionValue} >= 0`,
    ),
    check(
      'partner_commission_plan_percentage',
      sql`${table.commissionType} <> 'percentage' OR (${table.commissionValue} <= 100 AND COALESCE(${table.newCustomerCommissionValue}, 0) <= 100)`,
    ),
  ],
).enableRLS();

export type PartnerCommissionPlan = typeof partnerCommissionPlan.$inferSelect;

export const partner = pgTable(
  'partner',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    contact: text('contact'),
    note: text('note'),
    commissionPlanId: text('commission_plan_id')
      .notNull()
      .references(() => partnerCommissionPlan.id, { onDelete: 'restrict' }),
    ...timestamps,
  },
  (table) => [index('partner_commissionPlanId_idx').on(table.commissionPlanId)],
).enableRLS();

export type Partner = typeof partner.$inferSelect;

export const partnerCode = pgTable(
  'partner_code',
  {
    // 折扣、期限、上限與適用門市都在這張優惠券上
    couponId: text('coupon_id')
      .primaryKey()
      .references(() => coupon.id, { onDelete: 'cascade' }),
    partnerId: text('partner_id')
      .notNull()
      .references(() => partner.id, { onDelete: 'restrict' }),
    // 停用後不能再輸入或領取；已領進帳號的券到期前仍可用，所以不要改用 coupon.is_active
    disabledAt: timestamp('disabled_at'),
    ...timestamps,
  },
  (table) => [index('partnerCode_partnerId_idx').on(table.partnerId)],
).enableRLS();

export type PartnerCode = typeof partnerCode.$inferSelect;

// 合作連結每天被打開的次數，只供參考，不計分潤
export const partnerCodeClick = pgTable(
  'partner_code_click',
  {
    couponId: text('coupon_id')
      .notNull()
      .references(() => partnerCode.couponId, { onDelete: 'cascade' }),
    date: date('date').notNull(),
    clicks: integer('clicks').notNull(),
  },
  (table) => [primaryKey({ columns: [table.couponId, table.date] })],
).enableRLS();

// 不符合資格而用不了合作碼的會員，每人每碼一列
export const partnerCodeRefusal = pgTable(
  'partner_code_refusal',
  {
    couponId: text('coupon_id')
      .notNull()
      .references(() => partnerCode.couponId, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.couponId, table.userId] }),
    index('partnerCodeRefusal_userId_idx').on(table.userId),
  ],
).enableRLS();

// 用了合作碼的訂單；分潤方式是下單當下的快照，之後改方案或換方案都不影響
export const partnerOrder = pgTable(
  'partner_order',
  {
    orderId: text('order_id')
      .primaryKey()
      .references(() => order.id, { onDelete: 'cascade' }),
    couponId: text('coupon_id')
      .notNull()
      .references(() => partnerCode.couponId, { onDelete: 'restrict' }),
    commissionType: partnerCommissionTypeEnum('commission_type').notNull(),
    commissionValue: numeric('commission_value', {
      precision: 10,
      scale: 2,
    }).notNull(),
    isNewCustomer: boolean('is_new_customer').notNull(),
    ...timestamps,
  },
  (table) => [index('partnerOrder_couponId_idx').on(table.couponId)],
).enableRLS();

export type PartnerOrder = typeof partnerOrder.$inferSelect;

export const partnerRelations = relations(partner, ({ many, one }) => ({
  codes: many(partnerCode),
  commissionPlan: one(partnerCommissionPlan, {
    fields: [partner.commissionPlanId],
    references: [partnerCommissionPlan.id],
  }),
}));

export const partnerCodeRelations = relations(partnerCode, ({ one }) => ({
  coupon: one(coupon, {
    fields: [partnerCode.couponId],
    references: [coupon.id],
  }),
  partner: one(partner, {
    fields: [partnerCode.partnerId],
    references: [partner.id],
  }),
}));
