import { and, eq, gte, isNull, lt, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import {
  DAY_MS,
  PLATFORM_UTC_OFFSET_MS,
} from '../common/constants/timezone.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const HOUR_MS = 60 * 60 * 1000;

export interface HourlyOrders {
  hour: number;
  orders: number;
}

export const hourStart = (hour: number): number =>
  hour * HOUR_MS - PLATFORM_UTC_OFFSET_MS;

export const loadHourlyOrders = (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string | null,
  fromDay: number,
  throughDay: number,
  {
    at = order.createdAt,
    where,
    countStores,
  }: { at?: PgColumn; where?: SQL; countStores?: boolean } = {},
): Promise<(HourlyOrders & { stores?: number })[]> => {
  const hour = sql<number>`floor((extract(epoch from ${at}) + ${sql.raw(String(PLATFORM_UTC_OFFSET_MS / 1000))}) / ${sql.raw(String(HOUR_MS / 1000))})::int`;

  return db
    .select({
      hour,
      orders: sql<number>`count(*)::int`,
      ...(countStores
        ? { stores: sql<number>`count(distinct ${order.sellerId})::int` }
        : {}),
    })
    .from(order)
    .where(
      and(
        organizationId === null
          ? undefined
          : eq(order.sellerId, organizationId),
        gte(at, new Date(fromDay * DAY_MS - PLATFORM_UTC_OFFSET_MS)),
        lt(at, new Date(throughDay * DAY_MS - PLATFORM_UTC_OFFSET_MS)),
        eq(order.isTrial, false),
        isNull(order.prepaidPlanId),
        where,
      ),
    )
    .groupBy(hour);
};
