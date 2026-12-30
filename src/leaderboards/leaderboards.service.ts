import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import {
  getOrganizationCurrency,
  getOrganizationIdBySlug,
} from '../common/utils/organizations.js';
import { notBanned } from '../common/utils/users.js';
import {
  inMilestoneScope,
  inSerialScope,
} from '../customer-serials/customer-serials.js';
import {
  customerMilestone,
  customerSerial,
} from '../db/schema/customer-serials.js';
import {
  leaderboardSettlement,
  leaderboardSnapshot,
  type LeaderboardBoard,
} from '../db/schema/leaderboards.js';
import { order } from '../db/schema/orders.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';

import {
  ALL_TIME_PERIOD,
  LEADERBOARD_BOARDS,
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
import {
  currentPeriod,
  rankedOrders,
  rankOf,
  selectRanking,
  valuesOf,
} from './leaderboard-ranking.js';

interface RankedMember {
  // null＝結算後刪除帳號
  userId: string | null;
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

const assertPastPeriod = (period: string) => {
  if (period !== ALL_TIME_PERIOD && period > currentPeriod())
    throw new BadRequestException({
      error: 'Bad Request',
      code: 'badRequest',
      message: currentI18n()?.t('common.exceptions.badRequest') ?? 'badRequest',
    });
};

// 小遊戲在哪裡都能玩，不記門市，只有全品牌一個榜
const boardScope = (
  board: LeaderboardBoard,
  scope: LeaderboardScope,
): LeaderboardScope => (board === 'game' ? 'brand' : scope);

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
    scope: requestedScope,
    organizationSlug,
    period = currentPeriod(),
    limit = 10,
    offset = 0,
  }: LeaderboardQueryDto): Promise<LeaderboardDto> {
    const scope = boardScope(board, requestedScope);
    const members = await this.ranking(board, scope, organizationSlug, period);
    const page = members.slice(offset, offset + limit);
    const sellerId = await this.sellerIdOf(scope, organizationSlug);
    const [identities, currency] = await Promise.all([
      this.identities(
        page.flatMap(({ userId }) => userId ?? []),
        sellerId,
      ),
      board === 'spending' ? this.spendingCurrencyOf(sellerId) : null,
    ]);

    return {
      period,
      board,
      scope,
      currency,
      total: members.length,
      data: page.map(({ userId, rank, value }) => {
        const identity = userId ? identities.get(userId) : undefined;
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
        userId: customerMilestone.userId,
      })
      .from(customerMilestone)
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

  async spendingCurrencyOf(sellerId: string | null): Promise<string> {
    return sellerId === null
      ? BRAND_CURRENCY
      : getOrganizationCurrency(this.db, sellerId);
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
      .where(and(inArray(user.id, userIds), notBanned(new Date())));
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

  async listMine(
    userId: string,
    {
      scope,
      organizationSlug,
      period = currentPeriod(),
    }: MyLeaderboardQueryDto,
  ): Promise<MyLeaderboardRankDto[]> {
    const sellerId = await this.sellerIdOf(scope, organizationSlug);

    return Promise.all(
      LEADERBOARD_BOARDS.map(async (board) => {
        const members = await this.ranking(
          board,
          boardScope(board, scope),
          organizationSlug,
          period,
        );
        const mine = members.find((member) => member.userId === userId);
        return {
          board,
          rank: mine?.rank ?? null,
          value: mine?.value ?? 0,
          currency:
            board === 'spending'
              ? await this.spendingCurrencyOf(sellerId)
              : null,
          total: members.length,
        };
      }),
    );
  }

  forget(board: LeaderboardBoard): void {
    for (const key of this.rankings.keys())
      if (key.startsWith(`${board}:`)) this.rankings.delete(key);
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
    const settlementId = (await this.settlements(sellerId, period)).get(board);
    if (!settlementId) return selectRanking(this.db, board, sellerId, period);

    return this.db
      .select({
        userId: leaderboardSnapshot.userId,
        rank: leaderboardSnapshot.rank,
        value: leaderboardSnapshot.value,
      })
      .from(leaderboardSnapshot)
      .where(eq(leaderboardSnapshot.settlementId, settlementId))
      .orderBy(asc(leaderboardSnapshot.rank), asc(leaderboardSnapshot.userId));
  }

  private async settlements(
    sellerId: string | null,
    period: string,
  ): Promise<Map<LeaderboardBoard, string>> {
    const rows = await this.db
      .select({
        board: leaderboardSettlement.board,
        id: leaderboardSettlement.id,
      })
      .from(leaderboardSettlement)
      .where(
        and(
          eq(leaderboardSettlement.period, period),
          sellerId === null
            ? isNull(leaderboardSettlement.organizationId)
            : eq(leaderboardSettlement.organizationId, sellerId),
        ),
      );
    return new Map(rows.map(({ board, id }) => [board, id]));
  }

  async customerRanking(
    sellerId: string | null,
    period: string,
  ): Promise<CustomerRanking[]> {
    assertPastPeriod(period);
    const settlements = await this.settlements(sellerId, period);
    const spendingId = settlements.get('spending');
    const visitsId = settlements.get('visits');
    if (spendingId && visitsId)
      return this.settledCustomerRanking(sellerId, spendingId, visitsId);

    const { spending, visits } = valuesOf(sellerId);
    return this.db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
        spending: sql<number>`${spending}`.mapWith(Number),
        spendingRank: rankOf(spending),
        visits: sql<number>`${visits}`.mapWith(Number),
        visitsRank: rankOf(visits),
        serial: customerSerial.serial,
      })
      .from(order)
      .innerJoin(user, eq(user.id, order.userId))
      .leftJoin(customerSerial, isSerialOf(sellerId))
      .where(rankedOrders(sellerId, period))
      .groupBy(user.id, customerSerial.serial)
      .having(isNotNull(spending))
      .orderBy(desc(spending), asc(user.id));
  }

  private settledCustomerRanking(
    sellerId: string | null,
    spendingId: string,
    visitsId: string,
  ): Promise<CustomerRanking[]> {
    const spending = alias(leaderboardSnapshot, 'spending');
    const visits = alias(leaderboardSnapshot, 'visits');
    const visitors = this.db
      .select({ last: sql`COUNT(*) + 1` })
      .from(leaderboardSnapshot)
      .where(eq(leaderboardSnapshot.settlementId, visitsId));
    return this.db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
        spending: spending.value,
        spendingRank: spending.rank,
        visits: sql<number>`COALESCE(${visits.value}, 0)`.mapWith(Number),
        // 只買預購券、沒來過的會員不在來店天數榜，和即時計算一樣並列最後
        visitsRank:
          sql<number>`COALESCE(${visits.rank}, (${visitors}))`.mapWith(Number),
        serial: customerSerial.serial,
      })
      .from(spending)
      .innerJoin(user, eq(user.id, spending.userId))
      .leftJoin(
        visits,
        and(eq(visits.settlementId, visitsId), eq(visits.userId, user.id)),
      )
      .leftJoin(customerSerial, isSerialOf(sellerId))
      .where(eq(spending.settlementId, spendingId))
      .orderBy(asc(spending.rank), asc(user.id));
  }
}
