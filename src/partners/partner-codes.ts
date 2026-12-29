import { BadRequestException } from '@nestjs/common';

import { and, eq, sql, type SQL } from 'drizzle-orm';

import { coupon } from '../db/schema/coupons.js';
import { partnerCode, partnerCodeRefusal } from '../db/schema/partners.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const INELIGIBLE_REFUSALS = [
  'firstPurchaseCompleted',
  'newCustomerOfferUsed',
  'identityUsed',
  'perUserLimitReached',
] as const;
export type IneligibleRefusal = (typeof INELIGIBLE_REFUSALS)[number];

const isIneligible = (code: unknown): code is IneligibleRefusal =>
  INELIGIBLE_REFUSALS.some((refusal) => refusal === code);

export const isEnabledPartnerCoupon = (): SQL | undefined =>
  and(
    eq(coupon.issueTrigger, 'partner'),
    // RQB 會改寫 sql fragment 內的 Column，跨表欄位須寫死別名
    sql`EXISTS (SELECT 1 FROM ${partnerCode} AS "pc" WHERE "pc"."coupon_id" = ${coupon.id} AND "pc"."disabled_at" IS NULL)`,
  );

export const recordPartnerCodeRefusal = async (
  db: Pick<DrizzleDB, 'insert' | 'select'>,
  code: string,
  userId: string,
  error: unknown,
): Promise<void> => {
  if (!(error instanceof BadRequestException)) return;
  const response = error.getResponse();
  if (
    typeof response !== 'object' ||
    !('code' in response) ||
    !isIneligible(response.code)
  )
    return;

  const [found] = await db
    .select({ couponId: partnerCode.couponId })
    .from(partnerCode)
    .innerJoin(coupon, eq(coupon.id, partnerCode.couponId))
    .where(eq(sql`lower(${coupon.code})`, code.trim().toLowerCase()));
  if (found)
    await db
      .insert(partnerCodeRefusal)
      .values({ couponId: found.couponId, userId })
      .onConflictDoNothing();
};
