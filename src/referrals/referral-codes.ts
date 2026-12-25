import { randomInt } from 'crypto';

import { eq } from 'drizzle-orm';

import { referralCode } from '../db/schema/referrals.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

// 不含容易看錯的 0、O、1、I、L
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const REFERRAL_CODE_LENGTH = 8;

const randomCode = () =>
  Array.from(
    { length: REFERRAL_CODE_LENGTH },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');

export const normalizeReferralCode = (code: string) =>
  code.trim().toUpperCase();

export const ensureReferralCode = async (
  db: Pick<DrizzleDB, 'insert' | 'select'>,
  userId: string,
): Promise<string> => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [found] = await db
      .select({ code: referralCode.code })
      .from(referralCode)
      .where(eq(referralCode.userId, userId));
    if (found) return found.code;

    const [created] = await db
      .insert(referralCode)
      .values({ code: randomCode(), userId })
      .onConflictDoNothing()
      .returning({ code: referralCode.code });
    if (created) return created.code;
  }

  throw new Error('Could not generate a referral code');
};
