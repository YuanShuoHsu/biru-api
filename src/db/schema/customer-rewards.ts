import { relations, sql } from 'drizzle-orm';
import {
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
import { customerMilestone } from './customer-serials.js';
import {
  leaderboardBoardEnum,
  leaderboardSettlement,
  type RewardBoard,
} from './leaderboards.js';
import { organization } from './organizations.js';
import { pointTransaction } from './points.js';
import { referralReward } from './referrals.js';
import { user } from './users.js';

export const BRAND_REWARD_SETTING_ID = 'brand';

export const customerRewardSetting = pgTable(
  'customer_reward_setting',
  {
    // 門市用門市 id，全品牌用 brand
    id: text('id').primaryKey(),
    milestoneNoticeRemaining: integer('milestone_notice_remaining').notNull(),
    // null＝全品牌
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    ...timestamps,
  },
  (table) => [
    check(
      'customer_reward_setting_id_scope',
      sql`${table.id} = COALESCE(${table.organizationId}, 'brand')`,
    ),
    check(
      'customer_reward_setting_notice_not_negative',
      sql`${table.milestoneNoticeRemaining} >= 0`,
    ),
  ],
).enableRLS();

export type CustomerRewardSetting = typeof customerRewardSetting.$inferSelect;

export const customerReward = pgTable(
  'customer_reward',
  {
    id: text('id').primaryKey(),
    settingId: text('setting_id')
      .notNull()
      .references(() => customerRewardSetting.id, { onDelete: 'cascade' }),
    // 月榜獎勵：前 max_rank 名
    board: leaderboardBoardEnum('board').$type<RewardBoard>(),
    maxRank: integer('max_rank'),
    // 里程碑獎勵：第幾位顧客
    milestoneSerial: integer('milestone_serial'),
    couponId: text('coupon_id').references(() => coupon.id, {
      onDelete: 'restrict',
    }),
    points: integer('points'),
    ...timestamps,
  },
  (table) => [
    check(
      'customer_reward_target',
      sql`(${table.board} IS NULL) = (${table.maxRank} IS NULL) AND (${table.board} IS NULL) <> (${table.milestoneSerial} IS NULL)`,
    ),
    check(
      'customer_reward_prize',
      sql`(${table.couponId} IS NULL) <> (${table.points} IS NULL)`,
    ),
    check(
      'customer_reward_positive',
      sql`${table.maxRank} > 0 AND ${table.points} > 0`,
    ),
    check(
      'customer_reward_milestone_power_of_ten',
      sql`${table.milestoneSerial}::text ~ '^10*$'`,
    ),
    uniqueIndex('customerReward_settingId_board_maxRank_idx').on(
      table.settingId,
      table.board,
      table.maxRank,
    ),
    uniqueIndex('customerReward_settingId_milestoneSerial_idx').on(
      table.settingId,
      table.milestoneSerial,
    ),
    index('customerReward_couponId_idx').on(table.couponId),
  ],
).enableRLS();

export type CustomerReward = typeof customerReward.$inferSelect;

// 得獎當下照設定記下要給什麼，之後改設定不影響；issued_at 有值才是已經給了
export const customerRewardGrant = pgTable(
  'customer_reward_grant',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    milestoneId: text('milestone_id').references(() => customerMilestone.id, {
      onDelete: 'cascade',
    }),
    settlementId: text('settlement_id').references(
      () => leaderboardSettlement.id,
      { onDelete: 'cascade' },
    ),
    referralRewardId: text('referral_reward_id').references(
      () => referralReward.id,
      { onDelete: 'cascade' },
    ),
    couponId: text('coupon_id').references(() => coupon.id, {
      onDelete: 'restrict',
    }),
    points: integer('points'),
    issuedAt: timestamp('issued_at'),
    pointTransactionId: text('point_transaction_id').references(
      () => pointTransaction.id,
      { onDelete: 'set null' },
    ),
    userCouponId: text('user_coupon_id').references(() => userCoupon.id, {
      onDelete: 'set null',
    }),
    notifiedAt: timestamp('notified_at'),
    // 里程碑或推薦因全額退款收回，獎勵一併收回
    revokedAt: timestamp('revoked_at'),
    revocationNotifiedAt: timestamp('revocation_notified_at'),
    ...timestamps,
  },
  (table) => [
    check(
      'customer_reward_grant_source',
      sql`num_nonnulls(${table.milestoneId}, ${table.settlementId}, ${table.referralRewardId}) = 1`,
    ),
    check(
      'customer_reward_grant_prize',
      sql`(${table.couponId} IS NULL) <> (${table.points} IS NULL)`,
    ),
    uniqueIndex('customerRewardGrant_milestoneId_idx').on(table.milestoneId),
    uniqueIndex('customerRewardGrant_referralRewardId_idx').on(
      table.referralRewardId,
    ),
    uniqueIndex('customerRewardGrant_settlementId_userId_idx').on(
      table.settlementId,
      table.userId,
    ),
    index('customerRewardGrant_couponId_idx').on(table.couponId),
    index('customerRewardGrant_pointTransactionId_idx').on(
      table.pointTransactionId,
    ),
    index('customerRewardGrant_userCouponId_idx').on(table.userCouponId),
    index('customerRewardGrant_userId_idx').on(table.userId),
  ],
).enableRLS();

export type CustomerRewardGrant = typeof customerRewardGrant.$inferSelect;

export const customerRewardSettingRelations = relations(
  customerRewardSetting,
  ({ many, one }) => ({
    organization: one(organization, {
      fields: [customerRewardSetting.organizationId],
      references: [organization.id],
    }),
    rewards: many(customerReward),
  }),
);

export const customerRewardRelations = relations(customerReward, ({ one }) => ({
  coupon: one(coupon, {
    fields: [customerReward.couponId],
    references: [coupon.id],
  }),
  setting: one(customerRewardSetting, {
    fields: [customerReward.settingId],
    references: [customerRewardSetting.id],
  }),
}));

export const customerRewardGrantRelations = relations(
  customerRewardGrant,
  ({ one }) => ({
    coupon: one(coupon, {
      fields: [customerRewardGrant.couponId],
      references: [coupon.id],
    }),
    milestone: one(customerMilestone, {
      fields: [customerRewardGrant.milestoneId],
      references: [customerMilestone.id],
    }),
    referralReward: one(referralReward, {
      fields: [customerRewardGrant.referralRewardId],
      references: [referralReward.id],
    }),
    settlement: one(leaderboardSettlement, {
      fields: [customerRewardGrant.settlementId],
      references: [leaderboardSettlement.id],
    }),
    user: one(user, {
      fields: [customerRewardGrant.userId],
      references: [user.id],
    }),
  }),
);
