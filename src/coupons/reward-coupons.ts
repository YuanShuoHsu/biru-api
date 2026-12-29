import { randomBytes } from 'crypto';

import { type SQL, and, eq, gt, isNotNull, isNull, or } from 'drizzle-orm';

import {
  coupon,
  userCoupon,
  type Coupon,
  type CouponIssueTrigger,
} from '../db/schema/coupons.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

const SYSTEM_ISSUE_TRIGGERS: CouponIssueTrigger[] = ['memberTier', 'ownCup'];

// 不能在優惠券頁建立、修改或發放的原因
export const managedRefusal = (issueTrigger: Coupon['issueTrigger']) => {
  if (issueTrigger === 'partner') return 'partnerManaged';
  return issueTrigger !== null && SYSTEM_ISSUE_TRIGGERS.includes(issueTrigger)
    ? 'systemReserved'
    : null;
};

export const ensureSystemCoupon = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  values: typeof coupon.$inferInsert,
): Promise<void> => {
  // 代碼已被後台建立的優惠券用掉時，加上亂碼再試一次
  for (const code of [
    values.code,
    `${values.code}-${randomBytes(3).toString('hex').toUpperCase()}`,
  ]) {
    await tx
      .insert(coupon)
      .values({ ...values, code })
      .onConflictDoNothing();

    const [found] = await tx
      .select({ id: coupon.id })
      .from(coupon)
      .where(eq(coupon.id, values.id));
    if (found) return;
  }

  throw new Error(`System coupon ${values.id} could not be created`);
};

// 沒用過的刪掉，過期的留著計算多久內送過；已用掉的不追回，只在用它的訂單取消時不還（CouponsService.restore）。
// 先標記再刪：同時取消訂單還回來的券，要等它 commit 後才看得到沒用過
export const revokeRewardCoupons = async (
  tx: Pick<DrizzleDB, 'delete' | 'update'>,
  rewards: SQL | undefined,
): Promise<void> => {
  const now = new Date();
  await tx
    .update(userCoupon)
    .set({ revokedAt: now, updatedAt: now })
    .where(and(rewards, isNull(userCoupon.revokedAt)));
  await tx
    .delete(userCoupon)
    .where(
      and(
        rewards,
        isNotNull(userCoupon.revokedAt),
        isNull(userCoupon.usedAt),
        or(isNull(userCoupon.expiresAt), gt(userCoupon.expiresAt, now)),
      ),
    );
};
