import { Inject, Injectable } from '@nestjs/common';

import { and, count, desc, eq, gte, sql } from 'drizzle-orm';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import {
  PLATFORM_TIMEZONE,
  platformDateString,
  platformMonthStart,
} from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { coupon } from '../db/schema/coupons.js';
import { order } from '../db/schema/orders.js';
import {
  partner,
  partnerCode,
  partnerCodeClick,
  partnerOrder,
} from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { COUNTED_AT } from '../orders/counted-orders.js';
import { hashSecret } from '../tablets/tablet-credentials.js';

import type { PartnerResultsPageDto } from './dto/partner-results.dto.js';
import {
  COMMISSION,
  SETTLED_COMMISSION,
  isCommissionable,
} from './partner-commissions.js';
import { notFoundError } from './partner-errors.js';
import { PartnerSettlementsService } from './partner-settlements.service.js';

const MONTH_COUNT = 12;

@Injectable()
export class PartnerResultsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly partnerSettlementsService: PartnerSettlementsService,
  ) {}

  async getResults(token: string): Promise<PartnerResultsPageDto> {
    const [found] = await this.db
      .select({ id: partner.id, name: partner.name })
      .from(partner)
      .where(eq(partner.resultsTokenHash, hashSecret(token)));
    if (!found) throw notFoundError('resultsLinkInvalid');

    const [year, month] = platformDateString(new Date()).split('-').map(Number);
    const starts = Array.from({ length: MONTH_COUNT }, (_, index) =>
      platformMonthStart(year, month - 1 - index),
    );
    const months = starts.map((start) => platformDateString(start).slice(0, 7));
    const orderMonth = sql<string>`to_char(${COUNTED_AT} AT TIME ZONE 'UTC' AT TIME ZONE ${sql.raw(`'${PLATFORM_TIMEZONE}'`)}, 'YYYY-MM')`;
    const clickMonth = sql<string>`to_char(${partnerCodeClick.date}, 'YYYY-MM')`;
    const isOwn = and(
      eq(partnerCode.partnerId, found.id),
      eq(partnerCode.isTreat, false),
    );
    const [codes, orders, clicks, [unsettled], settlements] = await Promise.all(
      [
        this.db
          .select({ code: coupon.code, disabledAt: partnerCode.disabledAt })
          .from(partnerCode)
          .innerJoin(coupon, eq(coupon.id, partnerCode.couponId))
          .where(isOwn)
          .orderBy(desc(partnerCode.createdAt), desc(coupon.id)),
        this.db
          .select({
            commission: sql<number>`SUM(${COMMISSION})`.mapWith(Number),
            month: orderMonth,
            newCustomers:
              sql<number>`COUNT(*) FILTER (WHERE ${partnerOrder.isNewCustomer})`.mapWith(
                Number,
              ),
            orders: count(),
          })
          .from(partnerOrder)
          .innerJoin(order, eq(order.id, partnerOrder.orderId))
          .innerJoin(
            partnerCode,
            eq(partnerCode.couponId, partnerOrder.couponId),
          )
          .where(
            and(
              isOwn,
              isCommissionable,
              gte(COUNTED_AT, utcTimestampParam(starts[MONTH_COUNT - 1])),
            ),
          )
          .groupBy(orderMonth),
        this.db
          .select({
            clicks: sql<number>`SUM(${partnerCodeClick.clicks})`.mapWith(
              Number,
            ),
            month: clickMonth,
          })
          .from(partnerCodeClick)
          .innerJoin(
            partnerCode,
            eq(partnerCode.couponId, partnerCodeClick.couponId),
          )
          .where(
            and(
              isOwn,
              gte(partnerCodeClick.date, `${months[MONTH_COUNT - 1]}-01`),
            ),
          )
          .groupBy(clickMonth),
        this.db
          .select({
            commission:
              sql<number>`COALESCE(SUM(${COMMISSION} - ${SETTLED_COMMISSION}), 0)`.mapWith(
                Number,
              ),
          })
          .from(partnerOrder)
          .innerJoin(order, eq(order.id, partnerOrder.orderId))
          .innerJoin(
            partnerCode,
            eq(partnerCode.couponId, partnerOrder.couponId),
          )
          .where(isOwn),
        this.partnerSettlementsService.findByPartner(found.id),
      ],
    );

    return {
      codes: codes.map(({ code, disabledAt }) => ({
        code,
        isDisabled: disabledAt !== null,
      })),
      currency: BRAND_CURRENCY,
      months: months.map((month) => {
        const result = orders.find((row) => row.month === month);

        return {
          clicks: clicks.find((row) => row.month === month)?.clicks ?? 0,
          commission: result?.commission ?? 0,
          month,
          newCustomers: result?.newCustomers ?? 0,
          orders: result?.orders ?? 0,
        };
      }),
      partnerName: found.name,
      settlements: settlements.map(
        ({
          carriedOver,
          clawback,
          commission,
          healthSupplement,
          month,
          netPay,
          paidOn,
          payable,
          withholdingTax,
        }) => ({
          carriedOver,
          clawback,
          commission,
          healthSupplement,
          month,
          netPay,
          paidOn,
          payable,
          withholdingTax,
        }),
      ),
      unsettledCommission: unsettled.commission,
    };
  }
}
