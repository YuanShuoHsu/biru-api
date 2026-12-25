import { Inject, Injectable } from '@nestjs/common';

import { CouponsService } from '../coupons/coupons.service.js';
import type { UserCouponResponseDto } from '../coupons/dto/coupon-response.dto.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { RedeemPointsDto } from '../points/dto/redeem-points.dto.js';
import { badRequestError } from '../points/point-errors.js';
import { PointsService } from '../points/points.service.js';
import { findTabletMemberGrant } from '../tablets/tablet-member-grant.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import type { TabletMemberBenefitsResponseDto } from './dto/tablet-member-benefits.dto.js';

type Tablet = Pick<PairedTablet, 'id' | 'organizationId' | 'organizationSlug'>;

@Injectable()
export class TabletMemberBenefitsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly couponsService: CouponsService,
    private readonly pointsService: PointsService,
  ) {}

  async find(
    { id, organizationId, organizationSlug }: Tablet,
    grantId: string,
  ): Promise<TabletMemberBenefitsResponseDto> {
    const { userId } = await findTabletMemberGrant(this.db, id, grantId);
    const [coupons, { balance, redeemableCoupons }] = await Promise.all([
      this.couponsService.getAvailable(organizationSlug, userId),
      this.pointsService.findRedeemableAt(organizationId, userId),
    ]);

    return { coupons, pointsBalance: balance, redeemableCoupons };
  }

  async redeemPoints(
    { id, organizationId }: Tablet,
    grantId: string,
    { couponId, pointsCost }: RedeemPointsDto,
  ): Promise<UserCouponResponseDto> {
    const { userId } = await findTabletMemberGrant(this.db, id, grantId);
    const { redeemableCoupons } = await this.pointsService.findRedeemableAt(
      organizationId,
      userId,
    );
    if (!redeemableCoupons.some((coupon) => coupon.id === couponId))
      throw badRequestError('notRedeemable');

    return this.pointsService.redeem(userId, couponId, pointsCost);
  }
}
