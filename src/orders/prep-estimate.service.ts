import { Inject, Injectable } from '@nestjs/common';

import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';

import { utcTimestampParam } from '../common/utils/stats-buckets.js';

import { catalogItem } from '../db/schema/catalog.js';
import { menu, menuItem, offer } from '../db/schema/menus.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import type {
  PrepEstimateResponseDto,
  PrepTimeResponseDto,
} from './dto/prep-estimate-response.dto.js';
import { BOARD_AT, BOARD_WINDOW_MS } from './order-board-window.js';
import { awaitsCustomerCup } from './own-cup.js';
import {
  type ObservedPace,
  type QueuedOrder,
  displayPrepMinutes,
  estimatePrepMinutes,
  itemLeadTimeMinutes,
  observedItemPrepMinutes,
  observedPace,
  orderPrepMinutes,
} from './prep-estimate.js';
import { organizationNotFoundError } from '../common/utils/organizations.js';

export type PrepEstimateReader = Pick<DrizzleDB, 'query' | 'select'>;

const OBSERVED_WINDOW_MS = 30 * 60 * 1000;

const OBSERVED_ORDERS_LIMIT = 20;

const ITEM_OBSERVED_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

@Injectable()
export class PrepEstimateService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findBySlug(
    slug: string,
    leadMinutes = 0,
  ): Promise<PrepEstimateResponseDto> {
    const estimate = await this.findWhere(
      eq(organization.slug, slug),
      leadMinutes,
    );
    if (!estimate) throw organizationNotFoundError();
    return estimate;
  }

  findByOrganizationId(
    organizationId: string,
  ): Promise<PrepEstimateResponseDto | null> {
    return this.findWhere(eq(organization.id, organizationId));
  }

  async prepMinutesWith(
    organizationId: string,
    ownPrepMinutes: number,
  ): Promise<number> {
    const now = new Date();
    const [queue, pace] = await Promise.all([
      this.queueOf(this.db, organizationId, now),
      this.paceOf(this.db, organizationId, now),
    ]);

    return estimatePrepMinutes(queue, ownPrepMinutes, now, pace).minutes;
  }

  async orderPrepMinutesWith(
    tx: PrepEstimateReader,
    organizationId: string,
    orderId: string,
  ): Promise<number> {
    const items = await tx.query.orderItem.findMany({
      columns: { addOns: true, menuItemId: true },
      where: eq(orderItem.orderId, orderId),
    });
    const leadTimeOf = await this.leadTimesOf(tx, [
      ...new Set(
        items.flatMap((item) => [
          item.menuItemId,
          ...(item.addOns ?? []).map((addOn) => addOn.menuItemId),
        ]),
      ),
    ]);

    const now = new Date();
    const queue = await this.queueOf(tx, organizationId, now, orderId);
    const pace = await this.paceOf(tx, organizationId, now);

    return estimatePrepMinutes(
      queue,
      orderPrepMinutes(
        items.map((item) =>
          itemLeadTimeMinutes(leadTimeOf, item.menuItemId, item.addOns ?? []),
        ),
      ),
      now,
      pace,
    ).minutes;
  }

  async findPrepTimesBySlug(slug: string): Promise<PrepTimeResponseDto[]> {
    const org = await this.db.query.organization.findFirst({
      columns: { id: true },
      where: eq(organization.slug, slug),
    });
    if (!org) throw organizationNotFoundError();

    const [items, ready] = await Promise.all([
      this.db
        .select({ menuItemId: menuItem.id, name: catalogItem.name })
        .from(menuItem)
        .innerJoin(menu, eq(menuItem.menuId, menu.id))
        .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
        .where(eq(menu.organizationId, org.id))
        .orderBy(asc(menuItem.createdAt), asc(menuItem.id)),
      this.db.query.order.findMany({
        columns: { orderDate: true, paymentDate: true, readyAt: true },
        where: and(
          eq(order.sellerId, org.id),
          isNull(order.pickupTime),
          gte(
            order.readyAt,
            utcTimestampParam(new Date(Date.now() - ITEM_OBSERVED_WINDOW_MS)),
          ),
        ),
        with: { items: { columns: { addOns: true, menuItemId: true } } },
      }),
    ]);
    const leadTimeOf = await this.leadTimesOf(
      this.db,
      items.map(({ menuItemId }) => menuItemId),
    );
    const observedOf = observedItemPrepMinutes(
      ready.map(({ items, orderDate, paymentDate, readyAt }) => ({
        menuItemIds: items.flatMap((item) => [
          item.menuItemId,
          ...(item.addOns ?? []).map((addOn) => addOn.menuItemId),
        ]),
        readyAt: readyAt!,
        startedAt: paymentDate ?? orderDate,
      })),
    );

    return items.map(({ menuItemId, name }) => ({
      menuItemId,
      name,
      leadTimeMinutes: orderPrepMinutes([leadTimeOf(menuItemId)]),
      ...observedOf(menuItemId),
    }));
  }

  async existingOrganizationIds(organizationIds: string[]): Promise<string[]> {
    if (!organizationIds.length) return [];

    const rows = await this.db
      .select({ id: organization.id })
      .from(organization)
      .where(inArray(organization.id, organizationIds));

    return rows.map(({ id }) => id);
  }

  private async findWhere(
    where: SQL,
    leadMinutes = 0,
  ): Promise<PrepEstimateResponseDto | null> {
    const org = await this.db.query.organization.findFirst({
      columns: { id: true },
      where,
    });
    if (!org) return null;

    const now = new Date();
    const [queue, pace] = await Promise.all([
      this.queueOf(this.db, org.id, now),
      this.paceOf(this.db, org.id, now),
    ]);
    const { minutes, queuedOrders } = estimatePrepMinutes(
      queue,
      orderPrepMinutes([leadMinutes]),
      now,
      pace,
    );

    return {
      basis: pace === null ? 'leadTime' : 'observed',
      estimatedMinutes: displayPrepMinutes(minutes),
      queuedOrders,
    };
  }

  private async paceOf(
    db: PrepEstimateReader,
    organizationId: string,
    now: Date,
  ): Promise<ObservedPace | null> {
    const ready = await db
      .select({
        readyAt: order.readyAt,
        startedAt:
          sql`COALESCE(${order.paymentDate}, ${order.orderDate})`.mapWith(
            order.orderDate,
          ),
      })
      .from(order)
      .where(
        and(
          eq(order.sellerId, organizationId),
          gte(
            order.readyAt,
            utcTimestampParam(new Date(now.getTime() - OBSERVED_WINDOW_MS)),
          ),
        ),
      )
      .orderBy(desc(order.readyAt))
      .limit(OBSERVED_ORDERS_LIMIT);

    return observedPace(
      ready.map(({ readyAt, startedAt }) => ({ readyAt: readyAt!, startedAt })),
    );
  }

  private async queueOf(
    db: PrepEstimateReader,
    organizationId: string,
    now: Date,
    excludeOrderId?: string,
  ): Promise<QueuedOrder[]> {
    const processing = await db.query.order.findMany({
      columns: { pickupTime: true },
      where: and(
        eq(order.sellerId, organizationId),
        excludeOrderId ? ne(order.id, excludeOrderId) : undefined,
        eq(order.orderStatus, 'OrderProcessing'),
        gte(
          BOARD_AT,
          utcTimestampParam(new Date(now.getTime() - BOARD_WINDOW_MS)),
        ),
      ),
      with: {
        items: {
          columns: {
            addOns: true,
            cupReceivedAt: true,
            menuItemId: true,
            modifiers: true,
          },
        },
      },
    });
    const making = processing.flatMap((found) => {
      const items = found.items.filter((item) => !awaitsCustomerCup(item));
      return found.items.length && !items.length ? [] : [{ ...found, items }];
    });

    const menuItemIds = [
      ...new Set(
        making.flatMap(({ items }) =>
          items.flatMap((item) => [
            item.menuItemId,
            ...(item.addOns ?? []).map((addOn) => addOn.menuItemId),
          ]),
        ),
      ),
    ];
    const leadTimeOf = await this.leadTimesOf(db, menuItemIds);

    return making.map(({ items, pickupTime }) => ({
      pickupTime,
      prepMinutes: orderPrepMinutes(
        items.map((item) =>
          itemLeadTimeMinutes(leadTimeOf, item.menuItemId, item.addOns ?? []),
        ),
      ),
    }));
  }

  private async leadTimesOf(
    db: PrepEstimateReader,
    menuItemIds: string[],
  ): Promise<(menuItemId: string) => number> {
    const offers = menuItemIds.length
      ? await db.query.offer.findMany({
          columns: { deliveryLeadTimeMinutes: true, menuItemId: true },
          orderBy: [asc(offer.createdAt), asc(offer.id)],
          where: inArray(offer.menuItemId, menuItemIds),
        })
      : [];
    const leadTimes = new Map<string, number>();
    for (const o of offers)
      if (o.menuItemId && !leadTimes.has(o.menuItemId))
        leadTimes.set(o.menuItemId, o.deliveryLeadTimeMinutes ?? 0);
    return (menuItemId) => leadTimes.get(menuItemId) ?? 0;
  }
}
