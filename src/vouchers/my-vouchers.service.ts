import { Inject, Injectable } from '@nestjs/common';

import { and, count, eq, isNull, lt, or } from 'drizzle-orm';

import { walletCouponReminder } from '../coupons/coupon-reminders.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import { order } from '../db/schema/orders.js';
import { prepaidPurchase } from '../db/schema/prepaid-plans.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { isNewPurchase } from '../prepaid-plans/new-purchases.js';

import type { UnseenVouchersDto } from './dto/my-vouchers.dto.js';
import { findVouchersViewedAt } from './vouchers-viewed-at.js';

@Injectable()
export class MyVouchersService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly couponsService: CouponsService,
  ) {}

  async findUnseen(userId: string): Promise<UnseenVouchersDto> {
    // 滿額券付款後不會馬上發，等會員打開券或結帳才發；先發才數得到
    await this.couponsService.issueEarnedSpendCoupons(userId);

    const viewedAt = await findVouchersViewedAt(this.db, userId);
    const [coupons, [{ purchases }]] = await Promise.all([
      this.db
        .select({
          coupon: {
            isActive: coupon.isActive,
            validThrough: coupon.validThrough,
          },
          voucher: {
            createdAt: userCoupon.createdAt,
            expiresAt: userCoupon.expiresAt,
            usedAt: userCoupon.usedAt,
          },
        })
        .from(userCoupon)
        .innerJoin(coupon, eq(userCoupon.couponId, coupon.id))
        .where(and(eq(userCoupon.userId, userId), isNull(userCoupon.usedAt))),
      this.db
        .select({ purchases: count() })
        .from(prepaidPurchase)
        .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
        .where(and(eq(order.userId, userId), isNewPurchase(viewedAt))),
    ]);
    const unseen = coupons
      .map((walletCoupon) => walletCouponReminder(walletCoupon, viewedAt))
      .filter(({ isUnseen }) => isUnseen);

    const expiringSoonCount = unseen.filter(
      ({ isExpiringSoon }) => isExpiringSoon,
    ).length;

    return {
      expiringSoonCount,
      newCount: unseen.length - expiringSoonCount + purchases,
    };
  }

  async markViewed(userId: string, viewedAt: Date): Promise<void> {
    const seenAt = new Date(Math.min(viewedAt.getTime(), Date.now()));

    await this.db
      .update(user)
      .set({ vouchersViewedAt: seenAt })
      .where(
        and(
          eq(user.id, userId),
          or(isNull(user.vouchersViewedAt), lt(user.vouchersViewedAt, seenAt)),
        ),
      );
  }
}
