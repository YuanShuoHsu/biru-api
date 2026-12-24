import { randomUUID } from 'crypto';

import { and, asc, eq } from 'drizzle-orm';

import {
  BRAND_REWARD_SETTING_ID,
  customerReward,
  customerRewardGrant,
  customerRewardSetting,
} from '../db/schema/customer-rewards.js';
import type { LeaderboardBoard } from '../db/schema/leaderboards.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const DEFAULT_MILESTONE_NOTICE_REMAINING = 10;

type Tx = Pick<DrizzleDB, 'insert' | 'select'>;

export const rewardSettingId = (organizationId: string | null) =>
  organizationId ?? BRAND_REWARD_SETTING_ID;

export const milestoneNoticeRemaining = async (
  tx: Pick<DrizzleDB, 'select'>,
  organizationId: string | null,
): Promise<number> => {
  const [setting] = await tx
    .select({ remaining: customerRewardSetting.milestoneNoticeRemaining })
    .from(customerRewardSetting)
    .where(eq(customerRewardSetting.id, rewardSettingId(organizationId)));

  return setting?.remaining ?? DEFAULT_MILESTONE_NOTICE_REMAINING;
};

export const recordMilestoneReward = async (
  tx: Tx,
  {
    milestoneId,
    organizationId,
    serial,
    userId,
  }: {
    milestoneId: string;
    organizationId: string | null;
    serial: number;
    userId: string;
  },
): Promise<void> => {
  const [reward] = await tx
    .select({
      couponId: customerReward.couponId,
      points: customerReward.points,
    })
    .from(customerReward)
    .where(
      and(
        eq(customerReward.settingId, rewardSettingId(organizationId)),
        eq(customerReward.milestoneSerial, serial),
      ),
    );
  if (!reward) return;

  await tx
    .insert(customerRewardGrant)
    .values({ id: randomUUID(), milestoneId, userId, ...reward });
};

// 名額用人數算：同名次的人依 userIds 的順序（先達到的在前）遞補，不會因為同分多發
export const recordLeaderboardRewards = async (
  tx: Tx,
  {
    board,
    organizationId,
    settlementId,
    userIds,
  }: {
    board: LeaderboardBoard;
    organizationId: string | null;
    settlementId: string;
    userIds: string[];
  },
): Promise<void> => {
  const tiers = await tx
    .select({
      couponId: customerReward.couponId,
      maxRank: customerReward.maxRank,
      points: customerReward.points,
    })
    .from(customerReward)
    .where(
      and(
        eq(customerReward.settingId, rewardSettingId(organizationId)),
        eq(customerReward.board, board),
      ),
    )
    .orderBy(asc(customerReward.maxRank));
  const winners = userIds.slice(0, tiers.at(-1)?.maxRank ?? 0);
  if (!winners.length) return;

  await tx.insert(customerRewardGrant).values(
    winners.map((userId, index) => {
      const { couponId, points } = tiers.find(
        ({ maxRank }) => index < (maxRank ?? 0),
      )!;
      return { id: randomUUID(), couponId, points, settlementId, userId };
    }),
  );
};
