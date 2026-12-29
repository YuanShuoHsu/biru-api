import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { memberTierEnum } from './member-tiers.js';
import { order } from './orders.js';
import { prepaidTicket } from './prepaid-plans.js';
import { user } from './users.js';

export const couponDiscountTypeEnum = pgEnum('coupon_discount_type', [
  'fixed',
  'percentage',
]);
export type CouponDiscountType =
  (typeof couponDiscountTypeEnum.enumValues)[number];

export const couponScopeEnum = pgEnum('coupon_scope', ['order', 'item']);
export type CouponScope = (typeof couponScopeEnum.enumValues)[number];

export const couponIssueTriggerEnum = pgEnum('coupon_issue_trigger', [
  'signup',
  'birthday',
  'spend',
  'ownCup',
  'memberTier',
  'partner',
]);
export type CouponIssueTrigger =
  (typeof couponIssueTriggerEnum.enumValues)[number];

export const userCouponSourceEnum = pgEnum('user_coupon_source', [
  'granted',
  'claimed',
  'signup',
  'birthday',
  'spend',
  'redeemed',
  'ownCup',
  'memberTier',
  'customerReward',
  'referral',
]);
export type UserCouponSource = (typeof userCouponSourceEnum.enumValues)[number];

export const coupon = pgTable(
  'coupon',
  {
    id: text('id').primaryKey(),
    // 適用店家；null = 全部店家通用
    applicableOrganizationIds: text('applicable_organization_ids').array(),
    code: text('code').notNull(),
    discountCurrency: text('discount_currency').notNull().default('TWD'),
    discountType: couponDiscountTypeEnum('discount_type').notNull(),
    discountValue: numeric('discount_value', {
      precision: 10,
      scale: 2,
    }).notNull(),
    // 單點的任一飲品免費一份，只抵品項本體的價格，客製加價與加購照收
    freeDrink: boolean('free_drink').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    isClaimable: boolean('is_claimable').notNull().default(false),
    isPublic: boolean('is_public').notNull().default(false),
    issueMinSpend: numeric('issue_min_spend', { precision: 10, scale: 2 }),
    issueTrigger: couponIssueTriggerEnum('issue_trigger'),
    maxDiscountedQuantity: integer('max_discounted_quantity'),
    menuItemIds: text('menu_item_ids').array(),
    menuSectionIds: text('menu_section_ids').array(),
    minSubtotal: numeric('min_subtotal', { precision: 10, scale: 2 }),
    newCustomerOnly: boolean('new_customer_only').notNull().default(false),
    perUserLimit: integer('per_user_limit'),
    // 兌換所需點數；null = 不可用點數兌換
    pointsCost: integer('points_cost'),
    requiredMenuSectionIds: text('required_menu_section_ids').array(),
    scope: couponScopeEnum('scope').notNull().default('order'),
    totalLimit: integer('total_limit'),
    usedCount: integer('used_count').notNull().default(0),
    validFrom: timestamp('valid_from'),
    validThrough: timestamp('valid_through'),
    ...timestamps,
  },
  (table) => [uniqueIndex('coupon_code_unique').on(sql`lower(${table.code})`)],
).enableRLS();

export type Coupon = typeof coupon.$inferSelect;

export const userCoupon = pgTable(
  'user_coupon',
  {
    id: text('id').primaryKey(),
    couponId: text('coupon_id')
      .notNull()
      .references(() => coupon.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at'),
    grantedBy: text('granted_by'),
    // 升到哪一級送的升級禮；其他來源為 null
    memberTier: memberTierEnum('member_tier'),
    orderId: text('order_id').references(() => order.id, {
      onDelete: 'set null',
    }),
    // 發這張的條件已不成立，但券已用掉；用它的訂單取消時不還給會員
    revokedAt: timestamp('revoked_at'),
    source: userCouponSourceEnum('source').notNull(),
    sourceOrderId: text('source_order_id').references(() => order.id, {
      onDelete: 'set null',
    }),
    // 用這張預購券時自備杯、當單折不掉的 5 元換來的
    sourcePrepaidTicketId: text('source_prepaid_ticket_id').references(
      (): AnyPgColumn => prepaidTicket.id,
      { onDelete: 'set null' },
    ),
    usedAt: timestamp('used_at'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    index('userCoupon_userId_couponId_idx').on(table.userId, table.couponId),
    index('userCoupon_couponId_createdAt_idx').on(
      table.couponId,
      table.createdAt,
    ),
    index('userCoupon_orderId_idx').on(table.orderId),
    uniqueIndex('userCoupon_sourceOrderId_couponId_unique').on(
      table.sourceOrderId,
      table.couponId,
    ),
    index('userCoupon_sourcePrepaidTicketId_idx')
      .on(table.sourcePrepaidTicketId)
      .where(sql`${table.sourcePrepaidTicketId} is not null`),
    index('userCoupon_couponId_unused_idx')
      .on(table.couponId)
      .where(sql`"used_at" IS NULL`),
    // 領取與註冊禮每人每券限一張；granted 可重複補發、birthday 每年重發、spend 每筆達標訂單一張
    uniqueIndex('userCoupon_couponId_userId_source_unique')
      .on(table.couponId, table.userId, table.source)
      .where(sql`"source" IN ('claimed', 'signup')`),
  ],
).enableRLS();

export type UserCoupon = typeof userCoupon.$inferSelect;

export const couponRelations = relations(coupon, ({ many }) => ({
  userCoupons: many(userCoupon),
}));

export const userCouponRelations = relations(userCoupon, ({ one }) => ({
  coupon: one(coupon, {
    fields: [userCoupon.couponId],
    references: [coupon.id],
  }),
  user: one(user, {
    fields: [userCoupon.userId],
    references: [user.id],
  }),
}));
