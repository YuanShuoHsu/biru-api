import { randomUUID } from 'crypto';

import { type SQL, and, count, eq, gte, isNull } from 'drizzle-orm';

import {
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { notBanned } from '../common/utils/users.js';
import { userCoupon } from '../db/schema/coupons.js';
import { customerRewardGrant } from '../db/schema/customer-rewards.js';
import { order } from '../db/schema/orders.js';
import {
  referral,
  referralReward,
  referralSetting,
} from '../db/schema/referrals.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { isNotFullyRefunded } from '../orders/counted-orders.js';

type Tx = Pick<DrizzleDB, 'insert' | 'select' | 'update'>;

export const currentMonthStart = (): Date => {
  const now = toPlatformTime(new Date());
  return platformMonthStart(now.getUTCFullYear(), now.getUTCMonth());
};

export const countReferralRewards = async (
  db: Pick<DrizzleDB, 'select'>,
  referrerUserId: string,
  where?: SQL,
): Promise<number> => {
  const [{ value }] = await db
    .select({ value: count() })
    .from(referralReward)
    .innerJoin(referral, eq(referral.id, referralReward.referralId))
    .where(
      and(
        eq(referral.referrerUserId, referrerUserId),
        isNull(referralReward.revokedAt),
        where,
      ),
    );
  return value;
};

const syncOrder = async (tx: Tx, orderId: string): Promise<boolean> => {
  const [served] = await tx
    .select({ id: order.id })
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.orderStatus, 'OrderDelivered'),
        isNotFullyRefunded,
      ),
    );
  if (!served) {
    const revoked = await tx
      .update(referralReward)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(referralReward.orderId, orderId),
          isNull(referralReward.revokedAt),
        ),
      )
      .returning({ id: referralReward.id });
    return revoked.length > 0;
  }

  const [found] = await tx
    .select({
      referralId: referral.id,
      referrerUserId: referral.referrerUserId,
      rewardId: referralReward.id,
    })
    .from(referral)
    .innerJoin(userCoupon, eq(userCoupon.id, referral.userCouponId))
    .innerJoin(
      user,
      and(eq(user.id, referral.referrerUserId), notBanned(new Date())),
    )
    .leftJoin(
      referralReward,
      and(
        eq(referralReward.referralId, referral.id),
        isNull(referralReward.revokedAt),
      ),
    )
    .where(eq(userCoupon.orderId, orderId));
  if (!found || found.rewardId) return false;

  const [setting] = await tx.select().from(referralSetting);
  if (
    !setting ||
    (await countReferralRewards(
      tx,
      found.referrerUserId,
      gte(referralReward.createdAt, currentMonthStart()),
    )) >= setting.monthlyRewardLimit
  )
    return false;

  const referralRewardId = randomUUID();
  await tx.insert(referralReward).values({
    id: referralRewardId,
    createdAt: new Date(),
    orderId,
    referralId: found.referralId,
  });
  await tx.insert(customerRewardGrant).values({
    id: randomUUID(),
    couponId: setting.referrerCouponId,
    points: setting.referrerPoints,
    referralRewardId,
    userId: found.referrerUserId,
  });

  return true;
};

// 緊接在 syncCustomerSerials 後面呼叫，沿用它的鎖：同一位推薦人的朋友同時出餐，每月上限才不會多發
export const syncReferralRewards = async (
  tx: Tx,
  orders: { id: string }[],
): Promise<boolean> => {
  let changed = false;
  for (const { id } of orders) if (await syncOrder(tx, id)) changed = true;

  return changed;
};
