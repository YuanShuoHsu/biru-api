import { and, eq, or } from 'drizzle-orm';

import { notBanned } from '../../common/utils/users.js';
import { member } from '../../db/schema/organizations.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

// 只通知店長（owner）與平台管理員：金流與發票的異常，店員不參與
export const findAlertRecipients = (
  db: DrizzleDB,
  organizationId: string,
  now: Date,
) =>
  db
    .selectDistinct({ email: user.email, id: user.id, lang: user.lang })
    .from(user)
    .leftJoin(
      member,
      and(
        eq(member.userId, user.id),
        eq(member.organizationId, organizationId),
        eq(member.role, 'owner'),
      ),
    )
    .where(
      and(or(eq(user.role, 'admin'), eq(member.role, 'owner')), notBanned(now)),
    );

// 字軌掛在平台共用的綠界特店上，只有平台管理員能處理
export const findPlatformRecipients = (db: DrizzleDB, now: Date) =>
  db
    .select({ email: user.email, id: user.id, lang: user.lang })
    .from(user)
    .where(and(eq(user.role, 'admin'), notBanned(now)));

export type AlertRecipient = Awaited<
  ReturnType<typeof findAlertRecipients>
>[number];
