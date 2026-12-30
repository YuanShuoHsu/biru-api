import { Inject, Injectable } from '@nestjs/common';

import {
  type SQL,
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  like,
  lt,
  sql,
} from 'drizzle-orm';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import { roundMoney } from '../common/utils/money.js';
import { userCoupon } from '../db/schema/coupons.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  partner,
  partnerCode,
  partnerCodeClick,
  partnerCodeRefusal,
  partnerOrder,
} from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { soldItemCostSql } from '../inventory/sold-item-cost.js';
import {
  COUNTED_AT,
  isEffectiveOrder,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';
import { refundedQuantity } from '../orders/staff-meals.js';
import { reportPeriod } from '../points/report-period.js';

import type {
  PartnerReportDto,
  PartnerStoreReportDto,
  PartnerStoreReportRowDto,
  PartnerStoreResultsDto,
} from './dto/partner-report.dto.js';
import {
  COMMISSION,
  NET_REVENUE,
  isCommissionable,
} from './partner-commissions.js';

const isPromotional = eq(partnerCode.isTreat, false);

const byPartner = (rows: { partnerId: string; value: number }[]) =>
  new Map(rows.map(({ partnerId, value }) => [partnerId, value]));

const NO_TREATS = { treatCost: 0, treats: 0, unpricedTreatItems: 0 };

type Treats = typeof NO_TREATS;

type PartnerStoreRow = Pick<
  PartnerStoreReportRowDto,
  'partnerId' | 'partnerName'
> &
  PartnerStoreResultsDto;

const totalTreatsOf = (rows: Treats[]): Treats => ({
  treatCost: roundMoney(rows.reduce((sum, row) => sum + row.treatCost, 0)),
  treats: rows.reduce((sum, row) => sum + row.treats, 0),
  unpricedTreatItems: rows.reduce(
    (sum, row) => sum + row.unpricedTreatItems,
    0,
  ),
});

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
        .where(
          and(
            isPromotional,
            like(sql`${partnerCodeClick.date}::text`, `${month}-%`),
          ),
        )
        .groupBy(partnerCode.partnerId),
      this.db
        .select({ partnerId: partnerCode.partnerId, value: count() })
        .from(userCoupon)
        .innerJoin(partnerCode, eq(partnerCode.couponId, userCoupon.couponId))
        .where(
          and(
            isPromotional,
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
            isPromotional,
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
      currency: BRAND_CURRENCY,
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
          ...totalTreatsOf(stores),
          stores: stores.map(
            ({
              commission,
              newCustomers,
              orders,
              organizationId,
              organizationName,
              revenue,
              treatCost,
              treats,
              unpricedTreatItems,
            }) => ({
              commission,
              newCustomers,
              orders,
              organizationId,
              organizationName,
              revenue,
              treatCost,
              treats,
              unpricedTreatItems,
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
      currency: BRAND_CURRENCY,
      partners: results.map(
        ({
          commission,
          newCustomers,
          orders,
          partnerId,
          partnerName,
          revenue,
          treatCost,
          treats,
          unpricedTreatItems,
        }) => ({
          commission,
          newCustomers,
          orders,
          partnerId,
          partnerName,
          revenue,
          treatCost,
          treats,
          unpricedTreatItems,
        }),
      ),
    };
  }

  private async results(
    month: string,
    where?: SQL,
  ): Promise<PartnerStoreRow[]> {
    const [orderResults, treats] = await Promise.all([
      this.orderResults(month, where),
      this.treats(month, where),
    ]);
    const rows = new Map<string, PartnerStoreRow>(
      orderResults.map((row) => [
        `${row.partnerId}:${row.organizationId}`,
        { ...row, ...NO_TREATS },
      ]),
    );
    const orderIds = new Set<string>();
    for (const {
      cost,
      orderId,
      organizationId,
      organizationName,
      partnerId,
      partnerName,
    } of treats) {
      const key = `${partnerId}:${organizationId}`;
      const row = rows.get(key) ?? {
        ...NO_TREATS,
        commission: 0,
        newCustomers: 0,
        orders: 0,
        organizationId,
        organizationName,
        partnerId,
        partnerName,
        revenue: '0.00',
      };
      rows.set(key, {
        ...row,
        treatCost: roundMoney(row.treatCost + (cost ?? 0)),
        treats: row.treats + (orderIds.has(orderId) ? 0 : 1),
        unpricedTreatItems: row.unpricedTreatItems + (cost === null ? 1 : 0),
      });
      orderIds.add(orderId);
    }

    return [...rows.values()];
  }

  // 只有部分金額由招待券抵掉的品項，成本照抵掉的比例計
  private async treats(month: string, where?: SQL) {
    const { start, end } = reportPeriod(month);
    const items = await this.db
      .select({
        id: orderItem.id,
        orderId: order.id,
        organizationId: organization.id,
        organizationName: organization.name,
        partnerId: partner.id,
        partnerName: partner.name,
        quantity:
          sql<number>`${orderItem.orderQuantity} - ${refundedQuantity()}`.mapWith(
            Number,
          ),
        share:
          sql<number>`${orderItem.treatDiscount} / (${orderItem.unitPrice} * ${orderItem.orderQuantity})`.mapWith(
            Number,
          ),
      })
      .from(orderItem)
      .innerJoin(order, eq(order.id, orderItem.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .innerJoin(partnerCode, eq(partnerCode.couponId, order.couponId))
      .innerJoin(partner, eq(partner.id, partnerCode.partnerId))
      .where(
        and(
          gt(orderItem.treatDiscount, '0'),
          isEffectiveOrder,
          isNotFullyRefunded,
          gte(COUNTED_AT, start),
          lt(COUNTED_AT, end),
          where,
        ),
      )
      .orderBy(asc(partner.name), asc(organization.name), asc(orderItem.id));
    const served = items.filter(({ quantity }) => quantity > 0);
    const costs = new Map<string, number | null>();
    for (const organizationId of new Set(
      served.map((item) => item.organizationId),
    )) {
      const movements = sql.join(
        served
          .filter((item) => item.organizationId === organizationId)
          .map(
            ({ id, quantity }) =>
              sql`SELECT ${id}::text AS order_item_id, ${quantity}::int AS quantity`,
          ),
        sql` UNION ALL `,
      );
      const { rows } = await this.db.execute<{
        cost: string | null;
        key: string;
      }>(soldItemCostSql(organizationId, movements, 'orderItem'));
      for (const { cost, key } of rows)
        costs.set(key, cost === null ? null : Number(cost));
    }

    return served.map(({ share, ...item }) => {
      const cost = costs.get(item.id) ?? null;

      return { ...item, cost: cost === null ? null : cost * share };
    });
  }

  private orderResults(month: string, where?: SQL) {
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
