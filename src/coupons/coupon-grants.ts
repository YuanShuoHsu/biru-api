import { randomUUID } from 'crypto';

import { and, count, eq, isNull } from 'drizzle-orm';

import { walletCouponUnexpired } from '../common/utils/coupons.js';
import { coupon, userCoupon, type Coupon } from '../db/schema/coupons.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { managedRefusal } from './reward-coupons.js';

export const grantRefusal = (row: Coupon, organizationId?: string) => {
  if (
    organizationId &&
    (row.applicableOrganizationIds?.length !== 1 ||
      row.applicableOrganizationIds[0] !== organizationId)
  )
    return 'notGrantable';
  const managed = managedRefusal(row.issueTrigger);
  if (managed) return managed;
  if (!row.isActive) return 'grantInactive';
  if (row.validThrough && row.validThrough < new Date()) return 'grantExpired';
  return null;
};

export const isUsedUp = (
  { totalLimit, usedCount }: Pick<Coupon, 'totalLimit' | 'usedCount'>,
  reserved: number,
) => totalLimit !== null && usedCount + reserved >= totalLimit;

export const countUnusedWalletCoupons = async (
  db: Pick<DrizzleDB, 'select'>,
  couponId: string,
) => {
  const [{ value }] = await db
    .select({ value: count() })
    .from(userCoupon)
    .where(
      and(
        eq(userCoupon.couponId, couponId),
        isNull(userCoupon.usedAt),
        walletCouponUnexpired(),
      ),
    );
  return value;
};

// 得獎的會員都消費過了，限首次消費的券拿到也不能用
export const rewardRefusal = (row: Coupon, organizationId?: string) =>
  grantRefusal(row, organizationId) ??
  (row.newCustomerOnly ? 'rewardNewCustomerOnly' : null);

export const canIssueWalletCoupon = async (
  db: Pick<DrizzleDB, 'select'>,
  row: Coupon,
): Promise<boolean> =>
  !grantRefusal(row) &&
  !isUsedUp(
    row,
    row.totalLimit === null ? 0 : await countUnusedWalletCoupons(db, row.id),
  );

export const canIssueReward = async (
  db: Pick<DrizzleDB, 'select'>,
  row: Coupon,
): Promise<boolean> =>
  !rewardRefusal(row) && (await canIssueWalletCoupon(db, row));

export const issueRewardCoupon = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  couponId: string,
  userId: string,
  source: 'customerReward' | 'referral',
): Promise<string | null> => {
  const [locked] = await tx
    .select()
    .from(coupon)
    .where(eq(coupon.id, couponId))
    .for('update');
  if (!locked || !(await canIssueReward(tx, locked))) return null;

  const id = randomUUID();
  await tx.insert(userCoupon).values({ id, couponId, source, userId });

  return id;
};
