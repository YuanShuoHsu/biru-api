import { Inject, Injectable } from '@nestjs/common';

import { and, eq, sql } from 'drizzle-orm';

import { platformDateString } from '../common/constants/timezone.js';
import { usableAtOpenStore } from '../common/utils/coupons.js';
import { badRequestError } from '../coupons/coupon-errors.js';
import {
  countUnusedWalletCoupons,
  isUsedUp,
} from '../coupons/coupon-grants.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { customerCouponMapper } from '../coupons/customer-coupon.js';
import type { UserCouponResponseDto } from '../coupons/dto/coupon-response.dto.js';
import {
  findIdentityRefusal,
  findNewCustomerRefusal,
  holdsNewCustomerOffer,
} from '../coupons/new-customers.js';
import { type Coupon, coupon, userCoupon } from '../db/schema/coupons.js';
import { partnerCodeClick } from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  PartnerCodeRefusal,
  PublicPartnerCodeDto,
} from './dto/partner-code.dto.js';
import {
  isEnabledPartnerCoupon,
  recordPartnerCodeRefusal,
} from './partner-codes.js';
import { notFoundError } from './partner-errors.js';

@Injectable()
export class PartnerCodesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly couponsService: CouponsService,
  ) {}

  private async find(code: string): Promise<Coupon> {
    const found = await this.db.query.coupon.findFirst({
      where: and(
        sql`lower(${coupon.code}) = lower(${code.trim()})`,
        eq(coupon.isActive, true),
        isEnabledPartnerCoupon(),
        usableAtOpenStore(),
      ),
    });
    if (!found) throw notFoundError('codeNotFound');

    return found;
  }

  private async findMemberRefusal(
    found: Coupon,
    userId: string,
  ): Promise<PartnerCodeRefusal | 'verificationRequired' | null> {
    const claimed = await this.db.query.userCoupon.findFirst({
      columns: { id: true },
      where: and(
        eq(userCoupon.couponId, found.id),
        eq(userCoupon.userId, userId),
        eq(userCoupon.source, 'claimed'),
      ),
    });
    if (claimed) return 'alreadyClaimed';
    if (
      await this.couponsService.hasReachedPerUserLimit(this.db, found, userId)
    )
      return 'perUserLimitReached';
    if (!found.newCustomerOnly) return null;

    return (
      (await findNewCustomerRefusal(this.db, userId)) ??
      findIdentityRefusal(this.db, userId)
    );
  }

  private async findCodeRefusal(
    found: Coupon,
  ): Promise<PartnerCodeRefusal | null> {
    const now = new Date();
    if (found.validThrough && now > found.validThrough) return 'expired';
    if (
      found.totalLimit !== null &&
      isUsedUp(found, await countUnusedWalletCoupons(this.db, found.id))
    )
      return 'usedUp';

    return found.validFrom && now < found.validFrom ? 'notYetValid' : null;
  }

  async findPublic(
    code: string,
    userId: string | null,
  ): Promise<PublicPartnerCodeDto> {
    const found = await this.find(code);
    const [
      toCustomerCoupon,
      toApplicableOrganizations,
      memberRefusal,
      codeRefusal,
      holdsOffer,
    ] = await Promise.all([
      customerCouponMapper(this.db, [found]),
      this.couponsService.applicableOrganizationsMapper([found]),
      userId ? this.findMemberRefusal(found, userId) : null,
      this.findCodeRefusal(found),
      userId && found.newCustomerOnly
        ? holdsNewCustomerOffer(this.db, userId, found.id)
        : false,
    ]);
    const verificationRequired = memberRefusal === 'verificationRequired';
    if (userId && memberRefusal && !verificationRequired)
      await recordPartnerCodeRefusal(
        this.db,
        found.code,
        userId,
        badRequestError(memberRefusal),
      );

    return {
      ...toCustomerCoupon(found),
      ...toApplicableOrganizations(found),
      holdsNewCustomerOffer: holdsOffer,
      refusal: (verificationRequired ? null : memberRefusal) ?? codeRefusal,
      verificationRequired,
    };
  }

  async recordClick(code: string): Promise<void> {
    const { id } = await this.find(code);
    await this.db
      .insert(partnerCodeClick)
      .values({
        clicks: 1,
        couponId: id,
        date: platformDateString(new Date()),
      })
      .onConflictDoUpdate({
        set: { clicks: sql`${partnerCodeClick.clicks} + 1` },
        target: [partnerCodeClick.couponId, partnerCodeClick.date],
      });
  }

  async claim(code: string, userId: string): Promise<UserCouponResponseDto> {
    const found = await this.find(code);

    return this.couponsService
      .claimPartnerCode(found.id, userId)
      .catch(async (error: unknown) => {
        await recordPartnerCodeRefusal(this.db, found.code, userId, error);
        throw error;
      });
  }
}
