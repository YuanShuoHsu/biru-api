import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  type SQL,
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { isAuthorized } from '../auth/permissions.js';
import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import type { Language, LocalizedText } from '../db/schema/enums.js';
import { ingredient, supplier } from '../db/schema/inventory.js';
import { catalogItem } from '../db/schema/catalog.js';
import { menuItem } from '../db/schema/menus.js';
import { orderReview } from '../db/schema/order-reviews.js';
import { order } from '../db/schema/orders.js';
import { member, organization } from '../db/schema/organizations.js';
import { pointTransaction } from '../db/schema/points.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  type ExpiringIngredient,
  findExpiringIngredients,
} from '../inventory/expiring-lots.js';
import { inOpenStore, lowStockSql } from '../inventory/low-stock.js';
import { MailsService } from '../mails/mails.service.js';
import { localize } from '../menus/menus-public.service.js';
import type { PayrollDataIssue } from '../payroll/payroll-rules.service.js';

import { COUNTED_AT, isCountedOrder } from './counted-orders.js';
import { MenuItemSalesService } from './menu-item-sales.service.js';
import { OrderStatsService } from './order-stats.service.js';

const DASHBOARD_PAGE = '/dashboard';
const ORGANIZATIONS_PAGE = '/organizations';
const PAYROLL_RULE_SETS_PAGE = '/payroll-rule-sets';
const REVIEWS_PAGE = '/orders/reviews';
const LOW_REVIEW_MAX_RATING = 2;
const TOP_ITEM_LIMIT = 5;

const yesterdayOf = (now: Date) => {
  const until = new Date(platformMidnight(now.getTime()));
  return { since: new Date(until.getTime() - DAY_MS), until };
};

const adjustedBetween = (since: Date, until: Date) =>
  and(
    eq(pointTransaction.type, 'adjust'),
    // 排行榜和里程碑獎勵由系統發，不是人工調整
    isNotNull(pointTransaction.adjustedBy),
    gte(pointTransaction.createdAt, utcTimestampParam(since)),
    lt(pointTransaction.createdAt, utcTimestampParam(until)),
  );

const lowReviewedBetween = (since: Date, until: Date) =>
  and(
    lte(orderReview.rating, LOW_REVIEW_MAX_RATING),
    gte(orderReview.submittedAt, utcTimestampParam(since)),
    lt(orderReview.submittedAt, utcTimestampParam(until)),
  );

const dashboardPath = (slug: string) =>
  `${DASHBOARD_PAGE}?${new URLSearchParams({ organization: slug, range: 'yesterday' })}`;

const reviewsPath = (slug: string) =>
  `${REVIEWS_PAGE}?${new URLSearchParams({
    organization: slug,
    filterField: 'rating',
    filterOperator: '<=',
    filterValue: String(LOW_REVIEW_MAX_RATING),
    sortBy: 'submittedAt',
    sortDirection: 'desc',
  })}`;

const localizeExpiring = (rows: ExpiringIngredient[], lang: Language) =>
  rows.map(({ name, quantity, unitCode }) => ({
    name: localize(name, lang) ?? '',
    quantity,
    unitCode,
  }));

const localizeTopItems = (
  items: {
    name: LocalizedText | undefined;
    menuItemName: string;
    sold: number;
  }[],
  lang: Language,
) =>
  items.map(({ name, menuItemName, sold }) => ({
    name: localize(name, lang) ?? menuItemName,
    sold,
  }));

@Injectable()
export class OrderNotificationsService {
  private readonly logger = new Logger(OrderNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly menuItemSales: MenuItemSalesService,
    private readonly orderStats: OrderStatsService,
  ) {}

  async notifyDailySalesDigest(now = new Date()): Promise<number> {
    const { since, until } = yesterdayOf(now);

    const sellers = await this.db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        currency: organization.currency,
      })
      .from(organization)
      .where(
        or(
          this.soldOrAdjustedBetween(since, until),
          this.lowReviewedOrganization(since, until),
        ),
      );
    if (!sellers.length) return 0;

    const members = await this.db
      .select({
        organizationId: member.organizationId,
        role: member.role,
        email: user.email,
        lang: user.lang,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          inArray(
            member.organizationId,
            sellers.map(({ id }) => id),
          ),
          eq(member.joinedAsPlatformAdmin, false),
          notBanned(now),
        ),
      );

    const [adjustments, lowReviews] = await Promise.all([
      this.pointAdjustmentsBetween(since, until),
      this.lowReviewsBetween(since, until),
    ]);

    let notified = 0;
    for (const seller of sellers) {
      const recipients = members.filter(
        ({ organizationId, role }) =>
          organizationId === seller.id &&
          isAuthorized(role, { revenue: ['read'] }),
      );
      if (!recipients.length) continue;

      try {
        const [{ buckets, hourlyOrders, previous, refundedOrders }, topItems] =
          await Promise.all([
            this.dailyStats(seller.slug, since),
            this.topItems(seller.id, since, until),
          ]);
        const peakOrders = Math.max(...hourlyOrders);
        const sellerAdjustments = adjustments.flatMap(
          ({ organizationId, ...adjustment }) =>
            organizationId === seller.id ? [adjustment] : [],
        );
        const sellerLowReviews = lowReviews.flatMap(
          ({ organizationId, ...review }) =>
            organizationId === seller.id ? [review] : [],
        );

        for (const recipient of recipients) {
          const pointAdjustments = recipient.role
            .split(',')
            .some((role) => role.trim() === 'owner')
            ? sellerAdjustments
            : [];
          const recipientLowReviews = isAuthorized(recipient.role, {
            review: ['read'],
          })
            ? sellerLowReviews
            : [];
          if (
            !buckets[0].orders &&
            !pointAdjustments.length &&
            !recipientLowReviews.length
          )
            continue;

          try {
            await this.mails.sendDailySalesDigest({
              recipient,
              organizationName: seller.name,
              currency: seller.currency,
              date: since,
              path: dashboardPath(seller.slug),
              current: {
                orders: buckets[0].orders,
                revenue: buckets[0].revenue!,
              },
              previous: {
                orders: previous.orders,
                revenue: previous.revenue!,
              },
              peakHour: {
                hour: hourlyOrders.indexOf(peakOrders),
                orders: peakOrders,
              },
              pointAdjustments,
              lowReviews: recipientLowReviews,
              reviewsPath: reviewsPath(seller.slug),
              refundedOrders,
              topItems: localizeTopItems(topItems, recipient.lang),
            });
            notified += 1;
          } catch (error) {
            this.logger.error(error);
          }
        }
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }

  async notifyPlatformDailyDigest(
    now = new Date(),
    sweptImages = 0,
    payrollDataIssues: PayrollDataIssue[] = [],
  ): Promise<number> {
    const admins = await this.db
      .select({ email: user.email, lang: user.lang })
      .from(user)
      .where(and(eq(user.role, 'admin'), notBanned(now)));
    if (!admins.length) return 0;

    const { since, until } = yesterdayOf(now);
    const { expiringToday, expired } = await findExpiringIngredients(
      this.db,
      now,
    );
    const [stores, adjustments, lowReviews, lowStock] = await Promise.all([
      this.db
        .select({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          currency: organization.currency,
        })
        .from(organization)
        .where(
          or(
            this.soldOrAdjustedBetween(since, until),
            this.lowReviewedOrganization(since, until),
            inArray(
              organization.id,
              this.db
                .select({ id: ingredient.organizationId })
                .from(ingredient)
                .where(and(lowStockSql, inOpenStore(this.db))),
            ),
            inArray(organization.id, [
              ...new Set(
                [...expiringToday, ...expired].map(
                  ({ organizationId }) => organizationId,
                ),
              ),
            ]),
          ),
        )
        .orderBy(asc(organization.name)),
      this.pointAdjustmentsBetween(since, until),
      this.lowReviewsBetween(since, until),
      this.db
        .select({
          organizationId: ingredient.organizationId,
          name: ingredient.name,
          inventoryLevel: ingredient.inventoryLevel,
          lowStockThreshold: ingredient.lowStockThreshold,
          unitCode: ingredient.unitCode,
          supplierName: supplier.name,
        })
        .from(ingredient)
        .leftJoin(supplier, eq(supplier.id, ingredient.supplierId))
        .where(and(lowStockSql, inOpenStore(this.db)))
        .orderBy(asc(supplier.name), asc(ingredient.sortOrder)),
    ]);

    const sections = [];
    for (const { id, name, slug, currency } of stores) {
      let sales = null;
      try {
        const [{ buckets, hourlyOrders, previous, refundedOrders }, topItems] =
          await Promise.all([
            this.dailyStats(slug, since),
            this.topItems(id, since, until),
          ]);
        const peakOrders = Math.max(...hourlyOrders);
        sales = {
          current: { orders: buckets[0].orders, revenue: buckets[0].revenue! },
          previous: { orders: previous.orders, revenue: previous.revenue! },
          peakHour: {
            hour: hourlyOrders.indexOf(peakOrders),
            orders: peakOrders,
          },
          refundedOrders,
          topItems,
        };
      } catch (error) {
        this.logger.error(error);
      }
      sections.push({
        organizationName: name,
        currency,
        path: dashboardPath(slug),
        sales,
        pointAdjustments: adjustments.flatMap(
          ({ organizationId, ...adjustment }) =>
            organizationId === id ? [adjustment] : [],
        ),
        lowReviews: lowReviews.flatMap(({ organizationId, ...review }) =>
          organizationId === id ? [review] : [],
        ),
        reviewsPath: reviewsPath(slug),
        lowStock: lowStock.flatMap(
          ({ organizationId, lowStockThreshold, ...row }) =>
            organizationId === id
              ? [{ ...row, lowStockThreshold: lowStockThreshold! }]
              : [],
        ),
        expiringToday: expiringToday.filter(
          ({ organizationId }) => organizationId === id,
        ),
        expired: expired.filter(({ organizationId }) => organizationId === id),
      });
    }
    if (!sections.length && !sweptImages && !payrollDataIssues.length) return 0;

    let notified = 0;
    for (const recipient of admins) {
      try {
        await this.mails.sendPlatformDailyDigest({
          recipient,
          date: since,
          path: ORGANIZATIONS_PAGE,
          sweptImages,
          payrollData: {
            issues: payrollDataIssues,
            path: PAYROLL_RULE_SETS_PAGE,
          },
          stores: sections.map((section) => ({
            ...section,
            sales: section.sales && {
              ...section.sales,
              topItems: localizeTopItems(
                section.sales.topItems,
                recipient.lang,
              ),
            },
            lowStock: section.lowStock.map(({ name, ...row }) => ({
              ...row,
              name: localize(name, recipient.lang) ?? '',
            })),
            expiringToday: localizeExpiring(
              section.expiringToday,
              recipient.lang,
            ),
            expired: localizeExpiring(section.expired, recipient.lang),
          })),
        });
        notified += 1;
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }

  private pointAdjustmentsBetween(since: Date, until: Date) {
    const adjuster = alias(user, 'adjuster');
    return this.db
      .select({
        organizationId: pointTransaction.organizationId,
        adjuster: adjuster.name,
        member: user.name,
        points: pointTransaction.points,
        reason: pointTransaction.note,
      })
      .from(pointTransaction)
      .innerJoin(user, eq(user.id, pointTransaction.userId))
      .leftJoin(adjuster, eq(adjuster.id, pointTransaction.adjustedBy))
      .where(adjustedBetween(since, until))
      .orderBy(asc(pointTransaction.createdAt));
  }

  private lowReviewsBetween(since: Date, until: Date) {
    return this.db
      .select({
        organizationId: orderReview.organizationId,
        orderNumber: order.orderNumber,
        rating: orderReview.rating,
        comment: orderReview.comment,
      })
      .from(orderReview)
      .innerJoin(order, eq(order.id, orderReview.orderId))
      .where(lowReviewedBetween(since, until))
      .orderBy(asc(orderReview.rating), asc(orderReview.submittedAt));
  }

  private lowReviewedOrganization(since: Date, until: Date) {
    return inArray(
      organization.id,
      this.db
        .select({ id: orderReview.organizationId })
        .from(orderReview)
        .where(lowReviewedBetween(since, until)),
    );
  }

  private soldOrAdjustedBetween(since: Date, until: Date): SQL | undefined {
    return or(
      inArray(
        organization.id,
        this.db
          .select({ id: order.sellerId })
          .from(order)
          .where(
            and(
              isCountedOrder,
              isNull(order.prepaidPlanId),
              gte(COUNTED_AT, utcTimestampParam(since)),
              lt(COUNTED_AT, utcTimestampParam(until)),
            ),
          ),
      ),
      inArray(
        organization.id,
        this.db
          .select({ id: pointTransaction.organizationId })
          .from(pointTransaction)
          .where(adjustedBetween(since, until)),
      ),
    );
  }

  private async topItems(organizationId: string, since: Date, until: Date) {
    const top = (
      await this.menuItemSales.querySales(organizationId, since, until)
    )
      .filter(({ sold }) => sold > 0)
      .slice(0, TOP_ITEM_LIMIT);
    if (!top.length) return [];

    const names = new Map(
      (
        await this.db
          .select({ id: menuItem.id, name: catalogItem.name })
          .from(menuItem)
          .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
          .where(
            inArray(
              menuItem.id,
              top.map(({ menuItemId }) => menuItemId),
            ),
          )
      ).map(({ id, name }) => [id, name]),
    );
    return top.map(({ menuItemId, menuItemName, sold }) => ({
      name: names.get(menuItemId),
      menuItemName,
      sold,
    }));
  }

  private dailyStats(slug: string, since: Date) {
    return this.orderStats.getStats(
      slug,
      {
        since: since.toISOString(),
        bucketUnit: 'day',
        bucketSize: 1,
        bucketCount: 1,
      },
      true,
    );
  }
}
