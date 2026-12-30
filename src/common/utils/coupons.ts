import { and, eq, gt, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { coupon, userCoupon } from '../../db/schema/coupons.js';
import { organization } from '../../db/schema/organizations.js';
import { isForeignKeyViolation, pgConstraint } from './pg-errors.js';

// 排除點數兌換券：僅能以點數兌換取得，不參與輸碼／領取／自動發放
export const notPointsRedeem = () => isNull(coupon.pointsCost);

export const applicableToOrganization = (organizationId: string) =>
  or(
    isNull(coupon.applicableOrganizationIds),
    sql`${organizationId} = ANY(${coupon.applicableOrganizationIds})`,
  );

export const usableAtOpenStore = () =>
  or(
    isNull(coupon.applicableOrganizationIds),
    // RQB 會改寫 sql fragment 內的 Column，跨表欄位須寫死別名
    sql`EXISTS (SELECT 1 FROM ${organization} AS "org" WHERE "org"."id" = ANY(${coupon.applicableOrganizationIds}) AND "org"."closed_at" IS NULL)`,
  );

// 合作分潤只以一種幣別結算，合作碼即使是百分比折扣也不能跨幣別使用
export const usableInCurrency = (currency: string) =>
  or(
    eq(coupon.discountCurrency, currency),
    and(
      sql`${coupon.issueTrigger} IS DISTINCT FROM 'partner'`,
      eq(coupon.discountType, 'percentage'),
      or(isNull(coupon.minSubtotal), eq(coupon.minSubtotal, '0')),
    ),
  );

// 尚有額度：totalLimit 扣除已使用與已發出未使用（保留額度）的券
export const withinCapacity = () =>
  or(
    isNull(coupon.totalLimit),
    // RQB（db.query）會把 where 內 sql fragment 的所有 Column 改寫成主表別名，跨表欄位須寫死別名
    sql`${coupon.usedCount} + (SELECT COUNT(*) FROM ${userCoupon} AS "uc" WHERE "uc"."coupon_id" = ${coupon.id} AND "uc"."used_at" IS NULL AND ("uc"."expires_at" IS NULL OR "uc"."expires_at" > (now() AT TIME ZONE 'UTC'))) < ${coupon.totalLimit}`,
  );

export const withinValidity = () => {
  const now = new Date();
  return and(
    or(isNull(coupon.validFrom), lte(coupon.validFrom, now)),
    or(isNull(coupon.validThrough), gte(coupon.validThrough, now)),
  );
};

export const walletCouponUnexpired = (now = new Date()) =>
  or(isNull(userCoupon.expiresAt), gt(userCoupon.expiresAt, now));

export const isCouponDeleted = (error: unknown) =>
  isForeignKeyViolation(error) &&
  pgConstraint(error) === 'user_coupon_coupon_id_coupon_id_fk';
