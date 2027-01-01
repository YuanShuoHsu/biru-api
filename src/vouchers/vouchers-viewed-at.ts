import { eq } from 'drizzle-orm';

import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const findVouchersViewedAt = async (
  db: DrizzleDB,
  userId: string,
): Promise<Date | null> => {
  const member = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { vouchersViewedAt: true },
  });

  return member?.vouchersViewedAt ?? null;
};
