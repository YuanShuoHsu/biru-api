import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';

import {
  PLATFORM_TIMEZONE,
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { getOrganizationIdBySlug } from '../common/utils/organizations.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import { order } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  COUNTED_AT,
  isConfirmedRefund,
  isEffectiveOrder,
} from '../orders/counted-orders.js';

import {
  ALL_TIME_PERIOD,
  LEADERBOARD_BOARDS,
  type LeaderboardBoard,
  type LeaderboardQueryDto,
  type LeaderboardScope,
  type MyLeaderboardQueryDto,
} from './dto/leaderboard-query.dto.js';
import type {
  LeaderboardDto,
  MyLeaderboardRankDto,
} from './dto/leaderboard.dto.js';

interface RankedMember {
  userId: string;
  rank: number;
  value: number;
}

const RANKING_TTL_MS = 60_000;
const RANKING_CACHE_LIMIT = 1_000;

const currentPeriod = () =>
  toPlatformTime(new Date()).toISOString().slice(0, 7);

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

const VALUE_OF = {
  spending: sql`SUM(${netAmount})`,
  visits: sql`COUNT(DISTINCT (${COUNTED_AT} AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE})::date)`,
} satisfies Record<LeaderboardBoard, unknown>;

@Injectable()
export class LeaderboardsService {
  private readonly rankings = new Map<
    string,
    { cachedAt: number; members: Promise<RankedMember[]> }
  >();

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async list({
    board,
    scope,
    organizationSlug,
    period = currentPeriod(),
    limit = 10,
    offset = 0,
  }: LeaderboardQueryDto): Promise<LeaderboardDto> {
    const members = await this.ranking(board, scope, organizationSlug, period);

    return {
      period,
      board,
      scope,
      total: members.length,
      data: members.slice(offset, offset + limit).map(({ rank, value }) => ({
        rank,
        value,
        display: 'anonymous',
        name: null,
        imageUrl: null,
        serial: null,
      })),
    };
  }

  listMine(
    userId: string,
    {
      scope,
      organizationSlug,
      period = currentPeriod(),
    }: MyLeaderboardQueryDto,
  ): Promise<MyLeaderboardRankDto[]> {
    return Promise.all(
      LEADERBOARD_BOARDS.map(async (board) => {
        const members = await this.ranking(
          board,
          scope,
          organizationSlug,
          period,
        );
        const mine = members.find((member) => member.userId === userId);
        return {
          board,
          rank: mine?.rank ?? null,
          value: mine?.value ?? 0,
          total: members.length,
        };
      }),
    );
  }

  private async ranking(
    board: LeaderboardBoard,
    scope: LeaderboardScope,
    organizationSlug: string | undefined,
    period: string,
  ): Promise<RankedMember[]> {
    if (period !== ALL_TIME_PERIOD && period > currentPeriod())
      throw new BadRequestException({
        error: 'Bad Request',
        code: 'badRequest',
        message:
          currentI18n()?.t('common.exceptions.badRequest') ?? 'badRequest',
      });

    const key = [
      board,
      scope,
      scope === 'store' && organizationSlug,
      period,
    ].join(':');
    const now = Date.now();
    const cached = this.rankings.get(key);
    if (cached && now - cached.cachedAt < RANKING_TTL_MS) return cached.members;

    this.rankings.delete(key);
    if (this.rankings.size >= RANKING_CACHE_LIMIT)
      for (const [cachedKey, { cachedAt }] of this.rankings)
        if (now - cachedAt >= RANKING_TTL_MS) this.rankings.delete(cachedKey);
    if (this.rankings.size >= RANKING_CACHE_LIMIT) {
      const [oldestKey] = this.rankings.keys();
      this.rankings.delete(oldestKey);
    }

    const entry = {
      cachedAt: now,
      members: this.queryRanking(board, scope, organizationSlug, period),
    };
    this.rankings.set(key, entry);
    entry.members.catch(() => {
      if (this.rankings.get(key) === entry) this.rankings.delete(key);
    });
    return entry.members;
  }

  private async queryRanking(
    board: LeaderboardBoard,
    scope: LeaderboardScope,
    organizationSlug: string | undefined,
    period: string,
  ): Promise<RankedMember[]> {
    const sellerFilter =
      scope === 'store'
        ? eq(
            order.sellerId,
            await getOrganizationIdBySlug(this.db, organizationSlug ?? ''),
          )
        : undefined;
    const { from, to } = periodRange(period);
    const value = VALUE_OF[board];
    return this.db
      .select({
        userId: user.id,
        rank: sql<number>`RANK() OVER (ORDER BY ${value} DESC)`.mapWith(Number),
        value: sql<number>`${value}`.mapWith(Number),
      })
      .from(order)
      .innerJoin(user, eq(user.id, order.userId))
      .where(
        and(
          isEffectiveOrder,
          notBanned(new Date()),
          sellerFilter,
          from && gte(COUNTED_AT, utcTimestampParam(from)),
          to && lt(COUNTED_AT, utcTimestampParam(to)),
        ),
      )
      .groupBy(user.id)
      .orderBy(desc(value), asc(user.id));
  }
}
