import { and, eq, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';

import { member, organization } from '../../db/schema/organizations.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

// https://better-auth.com/docs/plugins/admin#api-method-admin-ban-user
export const notBanned = (now: Date) =>
  or(isNull(user.banned), eq(user.banned, false), lt(user.banExpires, now));

// 行銷信只能寄給同意接收、信箱已驗證且沒停權的會員
export const acceptsMarketing = (now: Date) =>
  and(
    eq(user.emailSubscribed, true),
    eq(user.emailVerified, true),
    notBanned(now),
  );

export const findStoreMembers = (
  db: DrizzleDB,
  organizationIds: string[],
  now: Date,
  ...conditions: SQL[]
) =>
  db
    .select({
      organizationId: member.organizationId,
      userId: member.userId,
      role: member.role,
      email: user.email,
      lang: user.lang,
      storeName: organization.name,
      storeSlug: organization.slug,
      currency: organization.currency,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(
      and(
        inArray(member.organizationId, [...new Set(organizationIds)]),
        notBanned(now),
        ...conditions,
      ),
    );
