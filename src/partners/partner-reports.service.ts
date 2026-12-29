import { Inject, Injectable } from '@nestjs/common';

import { type SQL, and, asc, count, eq, gte, like, lt, sql } from 'drizzle-orm';

import { userCoupon } from '../db/schema/coupons.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  partner,
  partnerCode,
  partnerCodeClick,
  partnerCodeRefusal,
  partnerOrder,
} from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { COUNTED_AT } from '../orders/counted-orders.js';
import { reportPeriod } from '../points/report-period.js';

import type {
  PartnerReportDto,
  PartnerStoreReportDto,
} from './dto/partner-report.dto.js';
import {
  COMMISSION,
  NET_REVENUE,
  isCommissionable,
} from './partner-commissions.js';

const byPartner = (rows: { partnerId: string; value: number }[]) =>
  new Map(rows.map(({ partnerId, value }) => [partnerId, value]));

@Injectable()
export class PartnerReportsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getReport(month: string): Promise<PartnerReportDto> {
    const { start, end } = reportPeriod(month);
    const [partners, results, clicks, claims, refusals] = await Promise.all([
      this.db
        .select({ partnerId: partner.id, partnerName: partner.name })
        .from(partner)
        .orderBy(asc(partner.name), asc(partner.id)),
      this.results(month),
      this.db
        .select({
          partnerId: partnerCode.partnerId,
          value: sql<number>`SUM(${partnerCodeClick.clicks})`.mapWith(Number),
        })
        .from(partnerCodeClick)
        .innerJoin(
          partnerCode,
          eq(partnerCode.couponId, partnerCodeClick.couponId),
        )
        .where(like(sql`${partnerCodeClick.date}::text`, `${month}-%`))
        .groupBy(partnerCode.partnerId),
      this.db
        .select({ partnerId: partnerCode.partnerId, value: count() })
        .from(userCoupon)
        .innerJoin(partnerCode, eq(partnerCode.couponId, userCoupon.couponId))
        .where(
          and(
            eq(userCoupon.source, 'claimed'),
            gte(userCoupon.createdAt, start),
            lt(userCoupon.createdAt, end),
          ),
        )
        .groupBy(partnerCode.partnerId),
      this.db
        .select({ partnerId: partnerCode.partnerId, value: count() })
        .from(partnerCodeRefusal)
        .innerJoin(
          partnerCode,
          eq(partnerCode.couponId, partnerCodeRefusal.couponId),
        )
        .where(
          and(
            gte(partnerCodeRefusal.createdAt, start),
            lt(partnerCodeRefusal.createdAt, end),
          ),
        )
        .groupBy(partnerCode.partnerId),
    ]);
    const clicksOf = byPartner(clicks);
    const claimsOf = byPartner(claims);
    const refusalsOf = byPartner(refusals);

    return {
      month,
      partners: partners.map((row) => {
        const stores = results.filter(
          ({ partnerId }) => partnerId === row.partnerId,
        );

        return {
          ...row,
          claims: claimsOf.get(row.partnerId) ?? 0,
          clicks: clicksOf.get(row.partnerId) ?? 0,
          commission: stores.reduce((sum, store) => sum + store.commission, 0),
          newCustomers: stores.reduce(
            (sum, store) => sum + store.newCustomers,
            0,
          ),
          orders: stores.reduce((sum, store) => sum + store.orders, 0),
          refusals: refusalsOf.get(row.partnerId) ?? 0,
          revenue: stores
            .reduce((sum, store) => sum + Number(store.revenue), 0)
            .toFixed(2),
          stores: stores.map(
            ({
              commission,
              newCustomers,
              orders,
              organizationId,
              organizationName,
              revenue,
            }) => ({
              commission,
              newCustomers,
              orders,
              organizationId,
              organizationName,
              revenue,
            }),
          ),
        };
      }),
    };
  }

  async getStoreReport(
    organizationId: string,
    month: string,
  ): Promise<PartnerStoreReportDto> {
    const results = await this.results(
      month,
      eq(order.sellerId, organizationId),
    );

    return {
      month,
      partners: results.map(
        ({
          commission,
          newCustomers,
          orders,
          partnerId,
          partnerName,
          revenue,
        }) => ({
          commission,
          newCustomers,
          orders,
          partnerId,
          partnerName,
          revenue,
        }),
      ),
    };
  }

  private results(month: string, where?: SQL) {
    const { start, end } = reportPeriod(month);

    return this.db
      .select({
        commission: sql<number>`SUM(${COMMISSION})`.mapWith(Number),
        newCustomers:
          sql<number>`COUNT(*) FILTER (WHERE ${partnerOrder.isNewCustomer})`.mapWith(
            Number,
          ),
        orders: count(),
        organizationId: organization.id,
        organizationName: organization.name,
        partnerId: partner.id,
        partnerName: partner.name,
        revenue: sql<string>`SUM(${NET_REVENUE})::numeric(12, 2)`,
      })
      .from(partnerOrder)
      .innerJoin(order, eq(order.id, partnerOrder.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .innerJoin(partnerCode, eq(partnerCode.couponId, partnerOrder.couponId))
      .innerJoin(partner, eq(partner.id, partnerCode.partnerId))
      .where(
        and(
          isCommissionable,
          gte(COUNTED_AT, start),
          lt(COUNTED_AT, end),
          where,
        ),
      )
      .groupBy(organization.id, organization.name, partner.id, partner.name)
      .orderBy(
        asc(partner.name),
        asc(partner.id),
        asc(organization.name),
        asc(organization.id),
      );
  }
}
