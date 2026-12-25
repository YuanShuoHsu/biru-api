import { Inject, Injectable } from '@nestjs/common';

import { eq, inArray } from 'drizzle-orm';

import {
  badRequestError as couponBadRequestError,
  notFoundError as couponNotFoundError,
} from '../coupons/coupon-errors.js';
import {
  canIssueReward,
  canIssueWalletCoupon,
  grantRefusal,
  rewardRefusal,
} from '../coupons/coupon-grants.js';
import { coupon, type Coupon } from '../db/schema/coupons.js';
import {
  REFERRAL_SETTING_ID,
  referralSetting,
} from '../db/schema/referrals.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  ReferralSettingDto,
  UpdateReferralSettingDto,
} from './dto/referral-setting.dto.js';
import { badRequestError } from './referral-errors.js';

const DEFAULT_MONTHLY_REWARD_LIMIT = 10;

const referredCouponRefusal = (row: Coupon) => {
  if (!row.newCustomerOnly) return 'referredCouponNotNewCustomerOnly';
  return row.isPublic ||
    row.isClaimable ||
    row.issueTrigger !== null ||
    row.pointsCost !== null
    ? 'referredCouponShared'
    : null;
};

export const canIssueReferredCoupon = async (
  db: Pick<DrizzleDB, 'select'>,
  row: Coupon,
): Promise<boolean> =>
  !referredCouponRefusal(row) && (await canIssueWalletCoupon(db, row));

@Injectable()
export class ReferralSettingsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async get(): Promise<ReferralSettingDto> {
    const [setting] = await this.db.select().from(referralSetting);
    if (!setting)
      return {
        id: REFERRAL_SETTING_ID,
        isEnabled: false,
        monthlyRewardLimit: DEFAULT_MONTHLY_REWARD_LIMIT,
        referredCoupon: null,
        referrerCoupon: null,
        referrerPoints: null,
      };

    const coupons = await this.db
      .select()
      .from(coupon)
      .where(
        inArray(
          coupon.id,
          [setting.referredCouponId, setting.referrerCouponId].filter(
            (id) => id !== null,
          ),
        ),
      );
    const describe = async (
      id: string | null,
      canIssue: typeof canIssueReward,
    ) => {
      const row = coupons.find((found) => found.id === id);
      return row
        ? {
            id: row.id,
            code: row.code,
            issuable: await canIssue(this.db, row),
          }
        : null;
    };

    return {
      id: setting.id,
      isEnabled: setting.isEnabled,
      monthlyRewardLimit: setting.monthlyRewardLimit,
      referredCoupon: await describe(
        setting.referredCouponId,
        canIssueReferredCoupon,
      ),
      referrerCoupon: await describe(setting.referrerCouponId, canIssueReward),
      referrerPoints: setting.referrerPoints,
    };
  }

  async update({
    isEnabled,
    monthlyRewardLimit,
    referredCouponId,
    referrerCouponId,
    referrerPoints,
    referrerRewardType,
  }: UpdateReferralSettingDto): Promise<ReferralSettingDto> {
    const values = {
      isEnabled,
      monthlyRewardLimit,
      referredCouponId,
      referrerCouponId:
        referrerRewardType === 'coupon' ? referrerCouponId! : null,
      referrerPoints: referrerRewardType === 'points' ? referrerPoints! : null,
    };

    await this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(referralSetting).for('update');
      const lockCoupon = async (id: string) => {
        const [row] = await tx
          .select()
          .from(coupon)
          .where(eq(coupon.id, id))
          .for('share');
        if (!row) throw couponNotFoundError('couponNotFound');
        return row;
      };
      // 已經設定好的券之後才停用或過期，不擋關閉功能或改其他欄位
      if (referredCouponId !== current?.referredCouponId) {
        const row = await lockCoupon(referredCouponId);
        const shared = referredCouponRefusal(row);
        if (shared) throw badRequestError(shared);
        const refusal = grantRefusal(row);
        if (refusal) throw couponBadRequestError(refusal);
      }
      if (
        values.referrerCouponId &&
        values.referrerCouponId !== current?.referrerCouponId
      ) {
        const refusal = rewardRefusal(
          await lockCoupon(values.referrerCouponId),
        );
        if (refusal) throw couponBadRequestError(refusal);
      }

      await tx
        .insert(referralSetting)
        .values(values)
        .onConflictDoUpdate({
          target: referralSetting.id,
          set: { ...values, updatedAt: new Date() },
        });
    });

    return this.get();
  }
}
