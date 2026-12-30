import { Inject, Injectable } from '@nestjs/common';

import {
  type SQL,
  and,
  asc,
  count,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  sql,
} from 'drizzle-orm';

import { organizationNotFoundError } from '../common/utils/organizations.js';
import { userCoupon } from '../db/schema/coupons.js';
import { customerRewardGrant } from '../db/schema/customer-rewards.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { referral, referralReward } from '../db/schema/referrals.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { COUNTED_AT, isNotFullyRefunded } from '../orders/counted-orders.js';
import { reportPeriod } from '../points/report-period.js';

import type {
  ReferralReportDto,
  ReferralStoreReportDto,
} from './dto/referral.dto.js';

@Injectable()
export class ReferralReportsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getReport(month: string): Promise<ReferralReportDto> {
    const { start, end } = reportPeriod(month);
    const hasPurchased = sql`EXISTS (${this.db
      .select({ id: order.id })
      .from(order)
      .where(
        and(
          eq(order.userId, referral.referredUserId),
          eq(order.orderStatus, 'OrderDelivered'),
          isNull(order.prepaidPlanId),
          isNotFullyRefunded,
        ),
      )})`;
    const [[bound], [rewards], stores] = await Promise.all([
      this.db
        .select({
          converted:
            sql<number>`COUNT(*) FILTER (WHERE ${hasPurchased})`.mapWith(
              Number,
            ),
          referred: count(),
        })
        .from(referral)
        .where(
          and(gte(referral.createdAt, start), lt(referral.createdAt, end)),
        ),
      this.db
        .select({
          coupons: count(customerRewardGrant.couponId),
          points:
            sql<number>`COALESCE(SUM(${customerRewardGrant.points}), 0)`.mapWith(
              Number,
            ),
          rewarded: count(),
        })
        .from(referralReward)
        .innerJoin(
          customerRewardGrant,
          and(
            eq(customerRewardGrant.referralRewardId, referralReward.id),
            isNotNull(customerRewardGrant.issuedAt),
          ),
        )
        .where(
          and(
            isNull(referralReward.revokedAt),
            gte(referralReward.createdAt, start),
            lt(referralReward.createdAt, end),
          ),
        ),
      this.stores(month),
    ]);

    return { month, ...bound, ...rewards, stores };
  }

  async getStoreReport(
    organizationId: string,
    month: string,
  ): Promise<ReferralStoreReportDto> {
    const [[found], [store]] = await Promise.all([
      this.stores(month, eq(order.sellerId, organizationId)),
      this.db
        .select({ currency: organization.currency, name: organization.name })
        .from(organization)
        .where(eq(organization.id, organizationId)),
    ]);
    if (!store) throw organizationNotFoundError();

    return (
      found ?? {
        currency: store.currency,
        discount: '0.00',
        orders: 0,
        organizationId,
        organizationName: store.name,
      }
    );
  }

  private stores(
    month: string,
    where?: SQL,
  ): Promise<ReferralStoreReportDto[]> {
    const { start, end } = reportPeriod(month);
    return this.db
      .select({
        currency: organization.currency,
        discount: sql<string>`SUM(COALESCE(${order.discount}, 0) - COALESCE(${order.ownCupDiscount}, 0))::numeric(10, 2)`,
        orders: count(),
        organizationId: organization.id,
        organizationName: organization.name,
      })
      .from(referral)
      .innerJoin(userCoupon, eq(userCoupon.id, referral.userCouponId))
      .innerJoin(order, eq(order.id, userCoupon.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        and(
          eq(order.orderStatus, 'OrderDelivered'),
          isNotFullyRefunded,
          gte(COUNTED_AT, start),
          lt(COUNTED_AT, end),
          where,
        ),
      )
      .groupBy(organization.id)
      .orderBy(asc(organization.name), asc(organization.id));
  }
}
