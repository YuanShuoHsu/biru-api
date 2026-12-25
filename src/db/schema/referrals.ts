import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { coupon, userCoupon } from './coupons.js';
import { order } from './orders.js';
import { user } from './users.js';

export const REFERRAL_SETTING_ID = 'brand';

export const referralSetting = pgTable(
  'referral_setting',
  {
    id: text('id').primaryKey().default(REFERRAL_SETTING_ID),
    // 關閉後不能再綁定；已經綁定的照常發推薦人獎勵
    isEnabled: boolean('is_enabled').notNull(),
    monthlyRewardLimit: integer('monthly_reward_limit').notNull(),
    // 被推薦人綁定時拿到的首單券
    referredCouponId: text('referred_coupon_id')
      .notNull()
      .references(() => coupon.id, { onDelete: 'restrict' }),
    referrerCouponId: text('referrer_coupon_id').references(() => coupon.id, {
      onDelete: 'restrict',
    }),
    referrerPoints: integer('referrer_points'),
    ...timestamps,
  },
  (table) => [
    check('referral_setting_single_row', sql`${table.id} = 'brand'`),
    check(
      'referral_setting_prize',
      sql`(${table.referrerCouponId} IS NULL) <> (${table.referrerPoints} IS NULL)`,
    ),
    check(
      'referral_setting_positive',
      sql`${table.monthlyRewardLimit} > 0 AND ${table.referrerPoints} > 0`,
    ),
    index('referralSetting_referredCouponId_idx').on(table.referredCouponId),
    index('referralSetting_referrerCouponId_idx').on(table.referrerCouponId),
  ],
).enableRLS();

export type ReferralSetting = typeof referralSetting.$inferSelect;

export const referralCode = pgTable('referral_code', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  ...timestamps,
}).enableRLS();

export const referral = pgTable(
  'referral',
  {
    id: text('id').primaryKey(),
    // null＝被推薦人已刪除帳號，仍算進推薦人的人數與每月上限
    referredUserId: text('referred_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    referrerUserId: text('referrer_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // 綁定時發給被推薦人的首單券
    userCouponId: text('user_coupon_id').references(() => userCoupon.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('referral_referredUserId_idx').on(table.referredUserId),
    index('referral_createdAt_idx').on(table.createdAt),
    index('referral_referrerUserId_idx').on(table.referrerUserId),
    index('referral_userCouponId_idx').on(table.userCouponId),
  ],
).enableRLS();

export type Referral = typeof referral.$inferSelect;

// 被推薦人的首單用首單券並出餐，推薦人得獎一次；收回後重新符合時另開一列
export const referralReward = pgTable(
  'referral_reward',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id').references(() => order.id, {
      onDelete: 'set null',
    }),
    referralId: text('referral_id')
      .notNull()
      .references(() => referral.id, { onDelete: 'cascade' }),
    revokedAt: timestamp('revoked_at'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('referralReward_referralId_active_idx')
      .on(table.referralId)
      .where(sql`${table.revokedAt} IS NULL`),
    index('referralReward_createdAt_idx').on(table.createdAt),
    index('referralReward_orderId_idx').on(table.orderId),
  ],
).enableRLS();

export const referralRelations = relations(referral, ({ many, one }) => ({
  referred: one(user, {
    fields: [referral.referredUserId],
    references: [user.id],
    relationName: 'referred',
  }),
  referrer: one(user, {
    fields: [referral.referrerUserId],
    references: [user.id],
    relationName: 'referrer',
  }),
  rewards: many(referralReward),
}));

export const referralRewardRelations = relations(referralReward, ({ one }) => ({
  referral: one(referral, {
    fields: [referralReward.referralId],
    references: [referral.id],
  }),
}));
