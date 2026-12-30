import { randomUUID } from 'crypto';

import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  max,
  sql,
} from 'drizzle-orm';

import { anniversary } from '../attendance/leave-rules.js';
import {
  BRAND_CURRENCY,
  BRAND_CURRENCY_RULES,
} from '../common/constants/currency-rules.js';
import { earnedCouponExpiresAt } from '../coupons/earned-coupons.js';
import {
  ensureSystemCoupon,
  revokeRewardCoupons,
} from '../coupons/reward-coupons.js';
import { userCoupon, type coupon } from '../db/schema/coupons.js';
import type { MemberTier } from '../db/schema/member-tiers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  MEMBER_TIER_RENEWAL_GIFTS,
  MEMBER_TIERS,
  tierRank,
  type MemberTierGift,
} from './member-tiers.js';

const { memberTierRenewalDiscount } = BRAND_CURRENCY_RULES;

const GIFT_COUPONS = {
  discount: {
    id: 'member-tier-renewal-discount',
    code: `TIER${memberTierRenewalDiscount}`,
    discountCurrency: BRAND_CURRENCY,
    discountType: 'fixed',
    discountValue: memberTierRenewalDiscount.toFixed(2),
    issueTrigger: 'memberTier',
  },
  freeDrink: {
    id: 'member-tier-gift',
    code: 'FREEDRINK',
    discountType: 'percentage',
    discountValue: '100.00',
    freeDrink: true,
    issueTrigger: 'memberTier',
    maxDiscountedQuantity: 1,
    scope: 'item',
  },
} as const satisfies Record<MemberTierGift, typeof coupon.$inferInsert>;
const GIFT_INTERVAL_MONTHS = 12;

const giftsOf = (userId: string, tiers: MemberTier[]) =>
  and(
    eq(userCoupon.userId, userId),
    eq(userCoupon.source, 'memberTier'),
    inArray(userCoupon.memberTier, tiers),
  );

const recentGiftsOf = (userId: string, tiers: MemberTier[], now: Date) =>
  and(
    giftsOf(userId, tiers),
    gt(userCoupon.createdAt, anniversary(now, -GIFT_INTERVAL_MONTHS)),
  );

const insertGift = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  userId: string,
  memberTier: MemberTier,
  gift: MemberTierGift,
  now: Date,
): Promise<void> => {
  const giftCoupon = GIFT_COUPONS[gift];
  await ensureSystemCoupon(tx, giftCoupon);
  await tx.insert(userCoupon).values({
    id: randomUUID(),
    couponId: giftCoupon.id,
    createdAt: now,
    expiresAt: earnedCouponExpiresAt(now),
    memberTier,
    source: 'memberTier',
    userId,
  });
};

// 現在升到這一級會送什麼
export const findMemberTierGift = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  tier: MemberTier,
  now: Date,
): Promise<MemberTierGift | null> => {
  const [latest] = await db
    .select({ createdAt: userCoupon.createdAt })
    .from(userCoupon)
    .where(giftsOf(userId, [tier]))
    .orderBy(desc(userCoupon.createdAt))
    .limit(1);
  if (!latest) return 'freeDrink';

  return latest.createdAt > anniversary(now, -GIFT_INTERVAL_MONTHS)
    ? null
    : MEMBER_TIER_RENEWAL_GIFTS[tier];
};

export const issueMemberTierGifts = async (
  tx: Pick<DrizzleDB, 'insert' | 'select' | 'update'>,
  userId: string,
  { fromTier, toTier }: { fromTier: MemberTier; toTier: MemberTier },
  now: Date,
): Promise<void> => {
  const reached = MEMBER_TIERS.slice(
    tierRank(fromTier) + 1,
    tierRank(toTier) + 1,
  );
  await tx
    .update(userCoupon)
    .set({ revokedAt: null, updatedAt: now })
    .where(recentGiftsOf(userId, reached, now));

  for (const tier of reached) {
    const gift = await findMemberTierGift(tx, userId, tier, now);
    if (gift) await insertGift(tx, userId, tier, gift, now);
  }
};

// 每個資格期間滿一年才會續期一次，不必再查 12 個月內送過沒有
export const issueMemberTierRenewalGift = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  userId: string,
  tier: MemberTier,
  now: Date,
): Promise<void> => {
  const gift = MEMBER_TIER_RENEWAL_GIFTS[tier];
  if (gift) await insertGift(tx, userId, tier, gift, now);
};

export type IssuedMemberTierGifts = Record<MemberTierGift, number> & {
  expiresAt: Date;
};

export const findIssuedMemberTierGifts = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  issuedAt: Date[],
): Promise<IssuedMemberTierGifts | null> => {
  const countOf = (gift: MemberTierGift) =>
    count(
      sql`case when ${eq(userCoupon.couponId, GIFT_COUPONS[gift].id)} then 1 end`,
    );
  const [issued] = await db
    .select({
      discount: countOf('discount'),
      expiresAt: max(userCoupon.expiresAt),
      freeDrink: countOf('freeDrink'),
    })
    .from(userCoupon)
    .where(
      and(
        eq(userCoupon.userId, userId),
        eq(userCoupon.source, 'memberTier'),
        inArray(userCoupon.createdAt, issuedAt),
        isNull(userCoupon.revokedAt),
      ),
    );

  return issued.expiresAt && { ...issued, expiresAt: issued.expiresAt };
};

export const revokeMemberTierGifts = (
  tx: Pick<DrizzleDB, 'delete' | 'update'>,
  userId: string,
  remainingTier: MemberTier,
): Promise<void> =>
  revokeRewardCoupons(
    tx,
    giftsOf(userId, MEMBER_TIERS.slice(tierRank(remainingTier) + 1)),
  );
