import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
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
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { getOrganizationIdBySlug } from '../common/utils/organizations.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import {
  inMilestoneScope,
  inSerialScope,
} from '../customer-serials/customer-serials.js';
import {
  customerMilestone,
  customerSerial,
} from '../db/schema/customer-serials.js';
import { order } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import {
  COUNTED_AT,
  isConfirmedRefund,
  isEffectiveOrder,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';

import {
  ALL_TIME_PERIOD,
  LEADERBOARD_BOARDS,
  type LeaderboardBoard,
  type LeaderboardMilestoneQueryDto,
  type LeaderboardQueryDto,
  type LeaderboardScope,
  type MyLeaderboardQueryDto,
} from './dto/leaderboard-query.dto.js';
import type {
  LeaderboardDto,
  LeaderboardMilestoneDto,
  MyLeaderboardRankDto,
} from './dto/leaderboard.dto.js';
import {
  ANONYMOUS_IDENTITY,
  leaderboardIdentityColumns,
  publicIdentity,
} from './leaderboard-identity.js';

interface RankedMember {
  userId: string;
  rank: number;
  value: number;
}

export interface CustomerRanking {
  userId: string;
  name: string;
  email: string;
  spending: number;
  spendingRank: number;
  visits: number;
  visitsRank: number;
  serial: number | null;
}

const RANKING_TTL_MS = 60_000;
const RANKING_CACHE_LIMIT = 1_000;

export const currentPeriod = () =>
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
  visits: sql`COUNT(DISTINCT (${COUNTED_AT} AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE})::date) FILTER (WHERE ${isNull(order.prepaidPlanId)})`,
} satisfies Record<LeaderboardBoard, unknown>;

const assertPastPeriod = (period: string) => {
  if (period !== ALL_TIME_PERIOD && period > currentPeriod())
    throw new BadRequestException({
      error: 'Bad Request',
      code: 'badRequest',
      message: currentI18n()?.t('common.exceptions.badRequest') ?? 'badRequest',
    });
};

const rankedOrders = (sellerId: string | null, period: string) => {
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

const rankOf = (value: SQL) =>
  sql<number>`RANK() OVER (ORDER BY ${value} DESC)`.mapWith(Number);

const isSerialOf = (sellerId: string | null) =>
  and(eq(customerSerial.userId, user.id), inSerialScope(sellerId));

@Injectable()
export class LeaderboardsService {
  private readonly rankings = new Map<
    string,
    { cachedAt: number; members: Promise<RankedMember[]> }
  >();

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly imageStorageService: ImageStorageService,
  ) {}

  async list({
    board,
    scope,
    organizationSlug,
    period = currentPeriod(),
    limit = 10,
    offset = 0,
  }: LeaderboardQueryDto): Promise<LeaderboardDto> {
    const members = await this.ranking(board, scope, organizationSlug, period);
    const page = members.slice(offset, offset + limit);
    const identities = await this.identities(
      page.map(({ userId }) => userId),
      await this.sellerIdOf(scope, organizationSlug),
    );

    return {
      period,
      board,
      scope,
      total: members.length,
      data: page.map(({ userId, rank, value }) => {
        const identity = identities.get(userId);
        const shown = identity ? publicIdentity(identity) : ANONYMOUS_IDENTITY;
        return {
          rank,
          value,
          ...shown,
          // 早期號碼容易認出是誰，匿名時不公開
          serial:
            shown.display === 'anonymous' ? null : (identity?.serial ?? null),
        };
      }),
    };
  }

  async listMilestones({
    scope,
    organizationSlug,
  }: LeaderboardMilestoneQueryDto): Promise<LeaderboardMilestoneDto[]> {
    const sellerId = await this.sellerIdOf(scope, organizationSlug);
    const milestones = await this.db
      .select({
        serial: customerMilestone.serial,
        reachedAt: customerMilestone.reachedAt,
        userId: user.id,
      })
      .from(customerMilestone)
      .leftJoin(
        user,
        and(eq(user.id, customerMilestone.userId), notBanned(new Date())),
      )
      .where(
        and(inMilestoneScope(sellerId), isNull(customerMilestone.revokedAt)),
      )
      .orderBy(asc(customerMilestone.serial));
    const identities = await this.identities(
      milestones.flatMap(({ userId }) => userId ?? []),
      sellerId,
    );

    return milestones.map(({ userId, ...milestone }) => {
      const identity = userId ? identities.get(userId) : undefined;
      return {
        ...milestone,
        ...(identity ? publicIdentity(identity) : ANONYMOUS_IDENTITY),
      };
    });
  }

  private async sellerIdOf(
    scope: LeaderboardScope,
    organizationSlug: string | undefined,
  ): Promise<string | null> {
    return scope === 'store'
      ? getOrganizationIdBySlug(this.db, organizationSlug ?? '')
      : null;
  }

  private async identities(userIds: string[], sellerId: string | null) {
    const rows = await this.db
      .select({
        id: user.id,
        serial: customerSerial.serial,
        ...leaderboardIdentityColumns,
      })
      .from(user)
      .leftJoin(customerSerial, isSerialOf(sellerId))
      .where(inArray(user.id, userIds));
    return new Map(
      rows.map(({ id, ...row }) => [
        id,
        {
          ...row,
          image: this.imageStorageService.publicMemberImage(row.image),
        },
      ]),
    );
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
    assertPastPeriod(period);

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
    const sellerId = await this.sellerIdOf(scope, organizationSlug);
    const value = VALUE_OF[board];
    // https://orm.drizzle.team/docs/select#aggregations
    return this.db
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
      .orderBy(desc(value), asc(user.id));
  }

  async customerRanking(
    sellerId: string | null,
    period: string,
  ): Promise<CustomerRanking[]> {
    assertPastPeriod(period);
    return this.db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
        spending: sql<number>`${VALUE_OF.spending}`.mapWith(Number),
        spendingRank: rankOf(VALUE_OF.spending),
        visits: sql<number>`${VALUE_OF.visits}`.mapWith(Number),
        visitsRank: rankOf(VALUE_OF.visits),
        serial: customerSerial.serial,
      })
      .from(order)
      .innerJoin(user, eq(user.id, order.userId))
      .leftJoin(customerSerial, isSerialOf(sellerId))
      .where(rankedOrders(sellerId, period))
      .groupBy(user.id, customerSerial.serial)
      .orderBy(desc(VALUE_OF.spending), asc(user.id));
  }
}
