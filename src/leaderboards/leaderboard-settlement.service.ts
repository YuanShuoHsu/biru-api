import { randomUUID } from 'crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { recordLeaderboardRewards } from '../customer-rewards/customer-reward-grants.js';
import {
  leaderboardBoardEnum,
  leaderboardSettlement,
  leaderboardSnapshot,
  type LeaderboardBoard,
} from '../db/schema/leaderboards.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import { previousPeriod, selectRanking } from './leaderboard-ranking.js';

const SNAPSHOT_BATCH_SIZE = 1000;

@Injectable()
export class LeaderboardSettlementService {
  private readonly logger = new Logger(LeaderboardSettlementService.name);

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async settlePreviousMonth(): Promise<number> {
    const period = previousPeriod();
    const stores = await this.db
      .select({ id: organization.id })
      .from(organization);

    let settled = 0;
    for (const organizationId of [null, ...stores.map(({ id }) => id)])
      for (const board of leaderboardBoardEnum.enumValues) {
        if (board === 'game' && organizationId) continue;

        try {
          if (await this.settle(board, organizationId, period)) settled++;
        } catch (error) {
          this.logger.error(
            `${period} ${organizationId ?? '全品牌'} 的 ${board} 榜結算失敗`,
            error,
          );
        }
      }

    return settled;
  }

  private settle(
    board: LeaderboardBoard,
    organizationId: string | null,
    period: string,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [settlement] = await tx
        .insert(leaderboardSettlement)
        .values({ id: randomUUID(), board, organizationId, period })
        .onConflictDoNothing()
        .returning({ id: leaderboardSettlement.id });
      if (!settlement) return false;

      const members = await selectRanking(tx, board, organizationId, period);
      for (let start = 0; start < members.length; start += SNAPSHOT_BATCH_SIZE)
        await tx.insert(leaderboardSnapshot).values(
          members.slice(start, start + SNAPSHOT_BATCH_SIZE).map((member) => ({
            id: randomUUID(),
            settlementId: settlement.id,
            ...member,
          })),
        );

      if (board !== 'game')
        await recordLeaderboardRewards(tx, {
          board,
          organizationId,
          settlementId: settlement.id,
          userIds: members.map(({ userId }) => userId),
        });

      return true;
    });
  }
}
