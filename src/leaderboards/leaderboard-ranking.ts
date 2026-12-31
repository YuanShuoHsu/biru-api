import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import {
  PLATFORM_TIMEZONE,
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import { gameRun } from '../db/schema/game-runs.js';
import type { LeaderboardBoard } from '../db/schema/leaderboards.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  COUNTED_AT,
  isConfirmedRefund,
  isEffectiveOrder,
  isMemberSpending,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';

import { heldPrepaidValue } from '../prepaid-plans/redeemed-value.js';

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

const netAmount = sql`${order.total} + ${heldPrepaidValue()} - COALESCE((
  SELECT SUM(${refund.amount}) FROM ${refund}
  WHERE ${and(eq(refund.orderId, order.id), isConfirmedRefund)}
), 0)`;

// 全品牌的消費金額只加 BRAND_CURRENCY 的門市，不同幣別不能直接相加
const isBrandCurrencyOrder = sql`EXISTS (
  SELECT 1 FROM ${organization}
  WHERE ${and(eq(organization.id, order.sellerId), eq(organization.currency, BRAND_CURRENCY))}
)`;

const visits = sql`COUNT(DISTINCT (${COUNTED_AT} AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE})::date)`;

export const valuesOf = (sellerId: string | null) =>
  ({
    spending:
      sellerId === null
        ? sql`SUM(${netAmount}) FILTER (WHERE ${isBrandCurrencyOrder})`
        : sql`SUM(${netAmount})`,
    visits,
  }) satisfies Record<Exclude<LeaderboardBoard, 'game'>, SQL>;

export const rankedOrders = (sellerId: string | null, period: string) => {
  const { from, to } = periodRange(period);
  return and(
    isEffectiveOrder,
    isNotFullyRefunded,
    isMemberSpending,
    notBanned(new Date()),
    // 預購券在用掉時才算消費，否則買了再退也能拿到排行榜獎勵
    isNull(order.prepaidPlanId),
    sellerId === null ? undefined : eq(order.sellerId, sellerId),
    from && gte(COUNTED_AT, utcTimestampParam(from)),
    to && lt(COUNTED_AT, utcTimestampParam(to)),
  );
};

export const rankOf = (value: SQL) =>
  sql<number>`RANK() OVER (ORDER BY ${value} DESC)`.mapWith(Number);

const selectGameRanking = (db: Pick<DrizzleDB, 'select'>, period: string) => {
  const { from, to } = periodRange(period);
  const value = sql`MAX(${gameRun.score})`;
  return db
    .select({
      userId: user.id,
      rank: rankOf(value),
      value: sql<number>`${value}`.mapWith(Number),
    })
    .from(gameRun)
    .innerJoin(user, eq(user.id, gameRun.userId))
    .where(
      and(
        isNotNull(gameRun.submittedAt),
        notBanned(new Date()),
        from && gte(gameRun.submittedAt, from),
        to && lt(gameRun.submittedAt, to),
      ),
    )
    .groupBy(user.id)
    .orderBy(desc(value), asc(user.id));
};

// https://orm.drizzle.team/docs/select#aggregations
export const selectRanking = (
  db: Pick<DrizzleDB, 'select'>,
  board: LeaderboardBoard,
  sellerId: string | null,
  period: string,
) => {
  if (board === 'game') return selectGameRanking(db, period);

  const value = valuesOf(sellerId)[board];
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
      .having(board === 'visits' ? gt(value, 0) : isNotNull(value))
      // 同分時先達到的在前，月榜獎勵的名額照這個順序遞補
      .orderBy(desc(value), asc(sql`MAX(${COUNTED_AT})`), asc(user.id))
  );
};
