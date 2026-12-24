import { randomUUID } from 'crypto';

import { and, count, eq, gt, inArray, isNull, max } from 'drizzle-orm';

import { anniversary } from '../attendance/leave-rules.js';
import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import {
  ensureSystemCoupon,
  revokeRewardCoupons,
} from '../coupons/reward-coupons.js';
import { userCoupon } from '../db/schema/coupons.js';
import type { MemberTier } from '../db/schema/member-tiers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  MEMBER_TIER_GIFT_VALID_DAYS,
  MEMBER_TIERS,
  tierRank,
} from './member-tiers.js';

const GIFT_COUPON_ID = 'member-tier-gift';
const GIFT_COUPON_CODE = 'FREEDRINK';
const GIFT_INTERVAL_MONTHS = 12;

const giftsOf = (userId: string, tiers: MemberTier[]) =>
  and(
    eq(userCoupon.userId, userId),
    eq(userCoupon.source, 'memberTier'),
    inArray(userCoupon.memberTier, tiers),
  );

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
  const received = await tx
    .update(userCoupon)
    .set({ revokedAt: null, updatedAt: now })
    .where(
      and(
        giftsOf(userId, reached),
        gt(userCoupon.createdAt, anniversary(now, -GIFT_INTERVAL_MONTHS)),
      ),
    )
    .returning({ tier: userCoupon.memberTier });
  const due = reached.filter(
    (reachedTier) => !received.some(({ tier }) => tier === reachedTier),
  );
  if (!due.length) return;

  await ensureSystemCoupon(tx, {
    id: GIFT_COUPON_ID,
    code: GIFT_COUPON_CODE,
    discountType: 'percentage',
    discountValue: '100.00',
    freeDrink: true,
    issueTrigger: 'memberTier',
    maxDiscountedQuantity: 1,
    scope: 'item',
  });
  await tx.insert(userCoupon).values(
    due.map((memberTier) => ({
      id: randomUUID(),
      couponId: GIFT_COUPON_ID,
      createdAt: now,
      expiresAt: new Date(
        platformMidnight(now.getTime()) +
          (MEMBER_TIER_GIFT_VALID_DAYS + 1) * DAY_MS,
      ),
      memberTier,
      source: 'memberTier' as const,
      userId,
    })),
  );
};

export const findIssuedMemberTierGifts = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  issuedAt: Date[],
): Promise<{ count: number; expiresAt: Date } | null> => {
  const [issued] = await db
    .select({ count: count(), expiresAt: max(userCoupon.expiresAt) })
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
