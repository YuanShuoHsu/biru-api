import { randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';

import { and, eq, gte, inArray, sql } from 'drizzle-orm';

import { notBanned } from '../common/utils/users.js';
import { badRequestError as couponBadRequestError } from '../coupons/coupon-errors.js';
import { customerCouponMapper } from '../coupons/customer-coupon.js';
import type { CustomerCouponDto } from '../coupons/dto/coupon-response.dto.js';
import {
  findIdentityRefusal,
  findNewCustomerRefusal,
  holdsNewCustomerOffer,
  lockNewCustomer,
  takeNewCustomerIdentity,
} from '../coupons/new-customers.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import {
  referral,
  referralCode,
  referralReward,
  referralSetting,
} from '../db/schema/referrals.js';
import { user, type User } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { maskName } from '../leaderboards/leaderboard-identity.js';

import type { MyReferralDto, PublicReferralDto } from './dto/referral.dto.js';
import { ensureReferralCode, normalizeReferralCode } from './referral-codes.js';
import { badRequestError, notFoundError } from './referral-errors.js';
import { countReferralRewards, currentMonthStart } from './referral-rewards.js';
import { canIssueReferredCoupon } from './referral-settings.service.js';

const publicName = ({
  name,
  nameModerationStatus,
}: Pick<User, 'name' | 'nameModerationStatus'>) =>
  nameModerationStatus === 'passed' ? maskName(name) : null;

@Injectable()
export class ReferralsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getMine(userId: string): Promise<MyReferralDto | null> {
    const setting = await this.findEnabledSetting(this.db);
    if (!setting) return null;

    const [
      code,
      member,
      coupons,
      referredCount,
      rewardedCount,
      rewardedThisMonth,
      bound,
      newCustomerRefusal,
      identityRefusal,
      holdsOffer,
    ] = await Promise.all([
      ensureReferralCode(this.db, userId),
      this.db.query.user.findFirst({
        where: eq(user.id, userId),
        columns: { name: true, nameModerationStatus: true },
      }),
      this.db
        .select()
        .from(coupon)
        .where(
          inArray(
            coupon.id,
            [setting.referredCouponId, setting.referrerCouponId].filter(
              (id) => id !== null,
            ),
          ),
        ),
      this.db.$count(referral, eq(referral.referrerUserId, userId)),
      countReferralRewards(this.db, userId),
      countReferralRewards(
        this.db,
        userId,
        gte(referralReward.createdAt, currentMonthStart()),
      ),
      this.db.$count(referral, eq(referral.referredUserId, userId)),
      findNewCustomerRefusal(this.db, userId),
      findIdentityRefusal(this.db, userId),
      holdsNewCustomerOffer(this.db, userId),
    ]);
    const referredCoupon = coupons.find(
      ({ id }) => id === setting.referredCouponId,
    )!;
    const referrerCoupon = coupons.find(
      ({ id }) => id === setting.referrerCouponId,
    );
    const [toCustomerCoupon, issuable] = await Promise.all([
      customerCouponMapper(this.db, coupons),
      canIssueReferredCoupon(this.db, referredCoupon),
    ]);

    return {
      code,
      publicName: member ? publicName(member) : null,
      referredCoupon: toCustomerCoupon(referredCoupon),
      reward: {
        coupon: referrerCoupon ? toCustomerCoupon(referrerCoupon) : null,
        points: setting.referrerPoints,
      },
      monthlyRewardLimit: setting.monthlyRewardLimit,
      referredCount,
      rewardedCount,
      rewardedThisMonth,
      canBind:
        issuable &&
        !bound &&
        !newCustomerRefusal &&
        identityRefusal !== 'identityUsed',
      verificationRequired: identityRefusal === 'verificationRequired',
      holdsNewCustomerOffer: holdsOffer,
    };
  }

  async findOfferedCoupon(): Promise<CustomerCouponDto | null> {
    const setting = await this.findEnabledSetting(this.db);
    const referredCoupon =
      setting &&
      (await this.db.query.coupon.findFirst({
        where: eq(coupon.id, setting.referredCouponId),
      }));
    if (
      !referredCoupon ||
      !(await canIssueReferredCoupon(this.db, referredCoupon))
    )
      return null;

    const toCustomerCoupon = await customerCouponMapper(this.db, [
      referredCoupon,
    ]);
    return toCustomerCoupon(referredCoupon);
  }

  async findPublic(code: string): Promise<PublicReferralDto> {
    const [offered, referrer] = await Promise.all([
      this.findOfferedCoupon(),
      this.findReferrer(this.db, code),
    ]);
    if (!offered || !referrer) throw notFoundError('codeNotFound');

    return {
      code: referrer.code,
      coupon: offered,
      referrerName: publicName(referrer),
    };
  }

  async bind(userId: string, code: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // 兩個人同時互相綁定時要排隊，後面的人才看得到前面的推薦關係
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('referral', 0))`,
      );
      await lockNewCustomer(tx, userId);

      const setting = await this.findEnabledSetting(tx);
      if (!setting) throw badRequestError('disabled');

      const referrer = await this.findReferrer(tx, code);
      if (!referrer) throw badRequestError('codeNotFound');
      if (referrer.id === userId) throw badRequestError('ownCode');

      const [bound] = await tx
        .select({ id: referral.id })
        .from(referral)
        .where(eq(referral.referredUserId, userId));
      if (bound) throw badRequestError('alreadyReferred');
      if (await this.isReferredBy(tx, referrer.id, userId))
        throw badRequestError('circular');

      const [referredCoupon] = await tx
        .select()
        .from(coupon)
        .where(eq(coupon.id, setting.referredCouponId))
        .for('update');
      if (
        !referredCoupon ||
        !(await canIssueReferredCoupon(tx, referredCoupon))
      )
        throw badRequestError('couponUnavailable');

      const refusal =
        (await findNewCustomerRefusal(tx, userId)) ??
        (await takeNewCustomerIdentity(tx, userId));
      if (refusal) throw couponBadRequestError(refusal);

      const userCouponId = randomUUID();
      await tx.insert(userCoupon).values({
        id: userCouponId,
        couponId: referredCoupon.id,
        source: 'referral',
        userId,
      });
      await tx.insert(referral).values({
        id: randomUUID(),
        createdAt: new Date(),
        referredUserId: userId,
        referrerUserId: referrer.id,
        userCouponId,
      });
    });
  }

  private async findEnabledSetting(db: Pick<DrizzleDB, 'select'>) {
    const [setting] = await db
      .select()
      .from(referralSetting)
      .where(eq(referralSetting.isEnabled, true));
    return setting;
  }

  private async findReferrer(db: Pick<DrizzleDB, 'select'>, code: string) {
    const [found] = await db
      .select({
        code: referralCode.code,
        id: user.id,
        name: user.name,
        nameModerationStatus: user.nameModerationStatus,
      })
      .from(referralCode)
      .innerJoin(user, eq(user.id, referralCode.userId))
      .where(
        and(
          eq(referralCode.code, normalizeReferralCode(code)),
          notBanned(new Date()),
        ),
      );
    return found;
  }

  // 往上找推薦人的推薦人，遇到 ancestorId 就是循環
  private async isReferredBy(
    db: Pick<DrizzleDB, 'execute'>,
    userId: string,
    ancestorId: string,
  ): Promise<boolean> {
    const { rows } = await db.execute<{ found: boolean }>(sql`
      WITH RECURSIVE ancestors AS (
        SELECT referrer_user_id FROM referral WHERE referred_user_id = ${userId}
        UNION
        SELECT parent.referrer_user_id
        FROM referral AS parent
        JOIN ancestors ON parent.referred_user_id = ancestors.referrer_user_id
      )
      SELECT EXISTS (
        SELECT 1 FROM ancestors WHERE referrer_user_id = ${ancestorId}
      ) AS found
    `);
    return rows[0].found;
  }
}
