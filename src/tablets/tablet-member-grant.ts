import { randomUUID } from 'node:crypto';

import { and, eq, gt, isNull } from 'drizzle-orm';

import { notBanned } from '../common/utils/users.js';
import { tabletMemberGrant } from '../db/schema/member-barcodes.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  memberGrantCartHash,
  type MemberGrantCart,
} from './member-grant-cart.js';
import { badRequestError } from './tablet-errors.js';

const GRANT_TTL_MS = 10 * 60 * 1000;

const usableGrant = (grantId: string, now: Date) =>
  and(
    eq(tabletMemberGrant.id, grantId),
    isNull(tabletMemberGrant.usedAt),
    gt(tabletMemberGrant.expiresAt, now),
  );

export const issueTabletMemberGrant = async (
  tx: Pick<DrizzleDB, 'insert'>,
  tabletId: string,
  userId: string,
  cart: MemberGrantCart,
) => {
  const [grant] = await tx
    .insert(tabletMemberGrant)
    .values({
      id: randomUUID(),
      tabletDeviceId: tabletId,
      userId,
      cartHash: memberGrantCartHash(cart),
      expiresAt: new Date(Date.now() + GRANT_TTL_MS),
    })
    .returning({
      id: tabletMemberGrant.id,
      expiresAt: tabletMemberGrant.expiresAt,
    });
  return grant;
};

export const findTabletMemberGrant = async (
  db: Pick<DrizzleDB, 'select'>,
  tabletId: string | undefined,
  grantId: string,
  cart?: MemberGrantCart,
): Promise<{ id: string; userId: string }> => {
  const now = new Date();
  const [grant] = tabletId
    ? await db
        .select({
          id: tabletMemberGrant.id,
          cartHash: tabletMemberGrant.cartHash,
          userId: tabletMemberGrant.userId,
        })
        .from(tabletMemberGrant)
        .innerJoin(user, eq(user.id, tabletMemberGrant.userId))
        .where(
          and(
            usableGrant(grantId, now),
            eq(tabletMemberGrant.tabletDeviceId, tabletId),
            notBanned(now),
          ),
        )
    : [];
  if (!grant) throw badRequestError('tabletMemberGrantInvalid');
  if (cart && grant.cartHash !== memberGrantCartHash(cart))
    throw badRequestError('tabletMemberGrantCartChanged');

  return { id: grant.id, userId: grant.userId };
};

export const consumeTabletMemberGrant = async (
  tx: Pick<DrizzleDB, 'update'>,
  grantId: string,
) => {
  const now = new Date();
  const consumed = await tx
    .update(tabletMemberGrant)
    .set({ usedAt: now })
    .where(usableGrant(grantId, now))
    .returning({ id: tabletMemberGrant.id });
  if (!consumed.length) throw badRequestError('tabletMemberGrantInvalid');
};
