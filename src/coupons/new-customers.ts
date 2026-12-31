import { createHash } from 'crypto';

import {
  type SQL,
  and,
  eq,
  gte,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';

import { LINE_PROVIDER_ID, lineLoginEnabled } from '../auth/line-login.js';
import { walletCouponUnexpired } from '../common/utils/coupons.js';

import { coupon, type Coupon, userCoupon } from '../db/schema/coupons.js';
import { newCustomerIdentity } from '../db/schema/new-customer-identities.js';
import { ORDER_TERMINAL_STATUSES, order } from '../db/schema/orders.js';
import { account } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { isNotFullyRefunded } from '../orders/counted-orders.js';

export const NEW_CUSTOMER_REFUSALS = [
  'firstPurchaseCompleted',
  'newCustomerOfferUsed',
] as const;
export type NewCustomerRefusal = (typeof NEW_CUSTOMER_REFUSALS)[number];

// 會員為什麼不能用新客優惠；null = 可以用。購買預購券不算消費，兌換成餐點並出餐才算
export const findNewCustomerRefusal = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  exceptOrderId?: string,
): Promise<NewCustomerRefusal | null> => {
  const hasOrder = async (where: SQL | undefined) => {
    const [found] = await db
      .select({ id: order.id })
      .from(order)
      .leftJoin(coupon, eq(coupon.id, order.couponId))
      .where(and(eq(order.userId, userId), where))
      .limit(1);
    return !!found;
  };

  if (
    await hasOrder(
      and(
        eq(order.orderStatus, 'OrderDelivered'),
        isNull(order.prepaidPlanId),
        eq(order.isTrial, false),
        isNotFullyRefunded,
      ),
    )
  )
    return 'firstPurchaseCompleted';

  return (await hasOrder(
    and(
      eq(coupon.newCustomerOnly, true),
      notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
      exceptOrderId ? ne(order.id, exceptOrderId) : undefined,
    ),
  ))
    ? 'newCustomerOfferUsed'
    : null;
};

// 沒用過的其他新客優惠；新客優惠只能擇一，領取前要提醒
export const holdsNewCustomerOffer = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  exceptCouponId?: string,
): Promise<boolean> => {
  const [found] = await db
    .select({ id: userCoupon.id })
    .from(userCoupon)
    .innerJoin(coupon, eq(coupon.id, userCoupon.couponId))
    .where(
      and(
        eq(userCoupon.userId, userId),
        isNull(userCoupon.usedAt),
        walletCouponUnexpired(),
        eq(coupon.isActive, true),
        eq(coupon.newCustomerOnly, true),
        or(isNull(coupon.validThrough), gte(coupon.validThrough, new Date())),
        exceptCouponId ? ne(coupon.id, exceptCouponId) : undefined,
      ),
    )
    .limit(1);
  return !!found;
};

export type IdentityRefusal = 'verificationRequired' | 'identityUsed';

// 註冊禮和限首次消費的券，同一個 LINE 帳號只能在一個會員帳號拿
export const needsNewCustomerIdentity = ({
  issueTrigger,
  newCustomerOnly,
}: Pick<Coupon, 'issueTrigger' | 'newCustomerOnly'>) =>
  newCustomerOnly || issueTrigger === 'signup';

// 還沒消費過的會員領生日券也要驗證，否則每年都能用新帳號再領
export const needsAutoCouponIdentity = (
  found: Pick<Coupon, 'issueTrigger' | 'newCustomerOnly'>,
  newCustomerRefusal: NewCustomerRefusal | null,
) =>
  needsNewCustomerIdentity(found) ||
  (found.issueTrigger === 'birthday' &&
    newCustomerRefusal !== 'firstPurchaseCompleted');

const findIdentityHashes = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
) =>
  (
    await db
      .select({ accountId: account.accountId })
      .from(account)
      .where(
        and(
          eq(account.userId, userId),
          eq(account.providerId, LINE_PROVIDER_ID),
        ),
      )
  ).map(({ accountId }) =>
    createHash('sha256')
      .update(`${LINE_PROVIDER_ID}:${accountId}`)
      .digest('hex'),
  );

const refusalOf = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
  hashes: string[],
): Promise<IdentityRefusal | null> => {
  if (hashes.length === 0) return 'verificationRequired';

  const owners = await db
    .select({ userId: newCustomerIdentity.userId })
    .from(newCustomerIdentity)
    .where(inArray(newCustomerIdentity.identityHash, hashes));

  return owners.every((owner) => owner.userId === userId)
    ? null
    : 'identityUsed';
};

export const findIdentityRefusal = async (
  db: Pick<DrizzleDB, 'select'>,
  userId: string,
): Promise<IdentityRefusal | null> =>
  lineLoginEnabled()
    ? refusalOf(db, userId, await findIdentityHashes(db, userId))
    : null;

// 要和發券、領券或送單在同一個 transaction，沒拿到優惠時才會一起復原
export const takeNewCustomerIdentity = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  userId: string,
): Promise<IdentityRefusal | null> => {
  if (!lineLoginEnabled()) return null;

  const hashes = await findIdentityHashes(tx, userId);
  if (hashes.length > 0)
    await tx
      .insert(newCustomerIdentity)
      .values(hashes.map((identityHash) => ({ identityHash, userId })))
      .onConflictDoUpdate({
        set: { createdAt: sql`now()` },
        setWhere: eq(newCustomerIdentity.userId, userId),
        target: newCustomerIdentity.identityHash,
      });

  return refusalOf(tx, userId, hashes);
};

// 同一位會員同時拿兩張新客優惠時要排隊，優惠券與 LINE 紀錄才不會互鎖
export const lockNewCustomer = (
  tx: Pick<DrizzleDB, 'execute'>,
  userId: string,
) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`new-customer:${userId}`}, 0))`,
  );
