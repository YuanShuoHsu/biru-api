import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNull,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';

import {
  PLATFORM_TIMEZONE,
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import type { LeaderboardBoard } from '../db/schema/leaderboards.js';
import { order } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  COUNTED_AT,
  isConfirmedRefund,
  isEffectiveOrder,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';

import { ALL_TIME_PERIOD } from './dto/leaderboard-query.dto.js';

export const currentPeriod = () =>
  toPlatformTime(new Date()).toISOString().slice(0, 7);

export const previousPeriod = () => {
  const [year, month] = currentPeriod().split('-').map(Number);
  return toPlatformTime(platformMonthStart(year, month - 2))
    .toISOString()
    .slice(0, 7);
};

const periodRange = (period: string) => {
  if (period === ALL_TIME_PERIOD) return {};
  const [year, month] = period.split('-').map(Number);
  return {
    from: platformMonthStart(year, month - 1),
    to: platformMonthStart(year, month),
  };
};

const netAmount = sql`${order.total} - COALESCE((
  SELECT SUM(${refund.amount}) FROM ${refund}
  WHERE ${and(eq(refund.orderId, order.id), isConfirmedRefund)}
), 0)`;

export const VALUE_OF = {
  spending: sql`SUM(${netAmount})`,
  visits: sql`COUNT(DISTINCT (${COUNTED_AT} AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE})::date) FILTER (WHERE ${isNull(order.prepaidPlanId)})`,
} satisfies Record<LeaderboardBoard, unknown>;

export const rankedOrders = (sellerId: string | null, period: string) => {
  const { from, to } = periodRange(period);
  return and(
    isEffectiveOrder,
    isNotFullyRefunded,
    isNull(order.staffEmployeeId),
    notBanned(new Date()),
    sellerId === null ? undefined : eq(order.sellerId, sellerId),
    from && gte(COUNTED_AT, utcTimestampParam(from)),
    to && lt(COUNTED_AT, utcTimestampParam(to)),
  );
};

export const rankOf = (value: SQL) =>
  sql<number>`RANK() OVER (ORDER BY ${value} DESC)`.mapWith(Number);

// https://orm.drizzle.team/docs/select#aggregations
export const selectRanking = (
  db: Pick<DrizzleDB, 'select'>,
  board: LeaderboardBoard,
  sellerId: string | null,
  period: string,
) => {
  const value = VALUE_OF[board];
  return (
    db
      .select({
        userId: user.id,
        rank: rankOf(value),
        value: sql<number>`${value}`.mapWith(Number),
      })
      .from(order)
      .innerJoin(user, eq(user.id, order.userId))
      .where(rankedOrders(sellerId, period))
      .groupBy(user.id)
      .having(board === 'visits' ? gt(value, 0) : undefined)
      // 同分時先達到的在前，月榜獎勵的名額照這個順序遞補
      .orderBy(desc(value), asc(sql`MAX(${COUNTED_AT})`), asc(user.id))
  );
};
