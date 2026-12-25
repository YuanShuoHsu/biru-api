import { randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';

import { asc, eq, inArray } from 'drizzle-orm';

import { badRequestError, notFoundError } from '../coupons/coupon-errors.js';
import { canIssueReward, rewardRefusal } from '../coupons/coupon-grants.js';
import { coupon } from '../db/schema/coupons.js';
import {
  customerReward,
  customerRewardSetting,
  type CustomerReward,
} from '../db/schema/customer-rewards.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  DEFAULT_MILESTONE_NOTICE_REMAINING,
  rewardSettingId,
} from './customer-reward-grants.js';
import type {
  CustomerRewardSettingDto,
  LeaderboardRewardInputDto,
  MilestoneRewardInputDto,
  UpdateCustomerRewardSettingDto,
} from './dto/customer-reward-setting.dto.js';

type RewardValues = Pick<
  CustomerReward,
  'board' | 'couponId' | 'maxRank' | 'milestoneSerial' | 'points'
>;

const keyOf = ({
  board,
  maxRank,
  milestoneSerial,
}: Pick<RewardValues, 'board' | 'maxRank' | 'milestoneSerial'>) =>
  `${board}:${maxRank}:${milestoneSerial}`;

const toValues = (
  reward: LeaderboardRewardInputDto | MilestoneRewardInputDto,
): RewardValues => ({
  board: 'board' in reward ? reward.board : null,
  couponId: reward.type === 'coupon' ? reward.couponId! : null,
  maxRank: 'board' in reward ? reward.maxRank : null,
  milestoneSerial: 'serial' in reward ? reward.serial : null,
  points: reward.type === 'points' ? reward.points! : null,
});

@Injectable()
export class CustomerRewardSettingsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async get(organizationId: string | null): Promise<CustomerRewardSettingDto> {
    const id = rewardSettingId(organizationId);
    const [[setting], rows] = await Promise.all([
      this.db
        .select()
        .from(customerRewardSetting)
        .where(eq(customerRewardSetting.id, id)),
      this.db
        .select({ coupon, reward: customerReward })
        .from(customerReward)
        .leftJoin(coupon, eq(coupon.id, customerReward.couponId))
        .where(eq(customerReward.settingId, id))
        .orderBy(
          asc(customerReward.board),
          asc(customerReward.maxRank),
          asc(customerReward.milestoneSerial),
        ),
    ]);
    const rewards = await Promise.all(
      rows.map(async ({ coupon: prize, reward }) => ({
        reward,
        prize: {
          id: reward.id,
          type: prize ? ('coupon' as const) : ('points' as const),
          points: reward.points,
          couponId: reward.couponId,
          couponCode: prize?.code ?? null,
          issuable: !prize || (await canIssueReward(this.db, prize)),
        },
      })),
    );

    return {
      id,
      milestoneNoticeRemaining:
        setting?.milestoneNoticeRemaining ?? DEFAULT_MILESTONE_NOTICE_REMAINING,
      leaderboardRewards: rewards.flatMap(
        ({ prize, reward: { board, maxRank } }) =>
          board && maxRank !== null ? [{ ...prize, board, maxRank }] : [],
      ),
      milestoneRewards: rewards.flatMap(
        ({ prize, reward: { milestoneSerial: serial } }) =>
          serial === null ? [] : [{ ...prize, serial }],
      ),
    };
  }

  async update(
    organizationId: string | null,
    {
      leaderboardRewards,
      milestoneNoticeRemaining,
      milestoneRewards,
    }: UpdateCustomerRewardSettingDto,
  ): Promise<CustomerRewardSettingDto> {
    const id = rewardSettingId(organizationId);
    const wanted = new Map(
      [...leaderboardRewards, ...milestoneRewards].map((reward) => {
        const values = toValues(reward);
        return [keyOf(values), values];
      }),
    );

    await this.db.transaction(async (tx) => {
      await tx
        .insert(customerRewardSetting)
        .values({ id, milestoneNoticeRemaining, organizationId })
        .onConflictDoUpdate({
          target: customerRewardSetting.id,
          set: { milestoneNoticeRemaining, updatedAt: new Date() },
        });
      const existing = await tx
        .select()
        .from(customerReward)
        .where(eq(customerReward.settingId, id));
      const current = new Map(
        existing.map((reward) => [keyOf(reward), reward]),
      );
      await this.assertCouponsUsable(
        tx,
        [...wanted].flatMap(([key, { couponId }]) =>
          couponId && couponId !== current.get(key)?.couponId ? couponId : [],
        ),
        organizationId,
      );

      const removed = existing.filter((reward) => !wanted.has(keyOf(reward)));
      if (removed.length)
        await tx.delete(customerReward).where(
          inArray(
            customerReward.id,
            removed.map((reward) => reward.id),
          ),
        );
      // 只動有變的列，異動紀錄才看得出改了什麼
      for (const [key, values] of wanted) {
        const saved = current.get(key);
        if (!saved)
          await tx
            .insert(customerReward)
            .values({ id: randomUUID(), settingId: id, ...values });
        else if (
          saved.couponId !== values.couponId ||
          saved.points !== values.points
        )
          await tx
            .update(customerReward)
            .set({
              couponId: values.couponId,
              points: values.points,
              updatedAt: new Date(),
            })
            .where(eq(customerReward.id, saved.id));
      }
    });

    return this.get(organizationId);
  }

  // 已經設定好的券之後才停用或過期，不擋其他獎勵的修改
  private async assertCouponsUsable(
    tx: Pick<DrizzleDB, 'select'>,
    couponIds: string[],
    organizationId: string | null,
  ): Promise<void> {
    if (!couponIds.length) return;

    const rows = await tx
      .select()
      .from(coupon)
      .where(inArray(coupon.id, couponIds))
      .for('share');
    if (rows.length < new Set(couponIds).size)
      throw notFoundError('couponNotFound');
    for (const row of rows) {
      const refusal = rewardRefusal(row, organizationId ?? undefined);
      if (refusal) throw badRequestError(refusal);
    }
  }
}
