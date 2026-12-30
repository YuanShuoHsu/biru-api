import { randomUUID } from 'crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, desc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm';

import {
  BRAND_CURRENCY,
  BRAND_CURRENCY_RULES,
} from '../common/constants/currency-rules.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { EARNED_COUPON_VALID_DAYS } from '../coupons/earned-coupons.js';
import {
  memberTierHistory,
  memberTierStatus,
  type MemberTier,
  type MemberTierChangeReason,
  type MemberTierStatus,
} from '../db/schema/member-tiers.js';
import { pointTransaction } from '../db/schema/points.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { toExpiresAt } from '../points/point-expiry.js';

import type { MyMemberTierDto } from './dto/my-member-tier.dto.js';
import {
  findMemberTierGift,
  issueMemberTierGifts,
  issueMemberTierRenewalGift,
  revokeMemberTierGifts,
} from './member-tier-gifts.js';
import {
  MEMBER_TIER_RENEWAL_GIFTS,
  MEMBER_TIER_RETENTION_POINTS,
  MEMBER_TIER_THRESHOLDS,
  MEMBER_TIERS,
  retentionReminderCutoff,
  tierForPoints,
  tierRank,
  type MemberTierGift,
} from './member-tiers.js';

type Tx = Pick<
  DrizzleDB,
  'delete' | 'execute' | 'insert' | 'select' | 'update'
>;

export type QualifyingPointsChange = { points: number; expiresAt: Date | null };

const tierName = (tier: MemberTier) =>
  currentI18n()?.t(`common.memberTiers.${tier}`) ?? tier;

@Injectable()
export class MemberTiersService {
  private readonly logger = new Logger(MemberTiersService.name);

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  // earn 與收回它的 revoke 共用同一個 expiresAt（付款日一年後），所以兩者合計就是該時點前 12 個月起賺到的淨點數
  private async qualifyingPoints(
    db: Pick<DrizzleDB, 'select'>,
    userId: string,
    since: Date,
    before?: Date,
  ): Promise<number> {
    const [{ points }] = await db
      .select({
        points:
          sql<number>`COALESCE(SUM(${pointTransaction.points}), 0)`.mapWith(
            Number,
          ),
      })
      .from(pointTransaction)
      .where(
        and(
          eq(pointTransaction.userId, userId),
          inArray(pointTransaction.type, ['earn', 'revoke']),
          gt(pointTransaction.expiresAt, since),
          before && lt(pointTransaction.expiresAt, before),
        ),
      );

    return points;
  }

  async upgrade(tx: Tx, userId: string): Promise<void> {
    const status = await this.lockStatus(tx, userId);
    const now = new Date();
    const current = status?.tier ?? 'starter';
    const qualified = tierForPoints(
      await this.qualifyingPoints(tx, userId, now),
    );

    if (tierRank(qualified) > tierRank(current))
      await this.change(tx, userId, current, qualified, 'qualified', now);
  }

  // 只有這次收回讓資格點數從達標變成未達標才降級，不因無關的退款再降
  async reassessAfterRefund(
    tx: Tx,
    userId: string,
    changes: QualifyingPointsChange[],
  ): Promise<void> {
    const status = await this.lockStatus(tx, userId);
    if (!status) return;

    const history = await tx
      .select()
      .from(memberTierHistory)
      .where(eq(memberTierHistory.userId, userId))
      .orderBy(desc(memberTierHistory.createdAt));
    const settled = history.find(
      ({ reason }) => reason === 'expired' || reason === 'retained',
    );
    let toTier: MemberTier = settled
      ? await this.settledTier(tx, settled)
      : 'starter';

    if (!settled || settled !== history[0]) {
      const threshold = MEMBER_TIER_THRESHOLDS[status.tier];
      const after = await this.qualifyingPoints(tx, userId, status.qualifiedAt);
      const lost = -changes
        .filter(({ expiresAt }) => expiresAt && expiresAt > status.qualifiedAt)
        .reduce((sum, { points }) => sum + points, 0);
      if (after >= threshold || after + lost < threshold) return;

      const qualified = tierForPoints(after);
      if (tierRank(qualified) > tierRank(toTier)) toTier = qualified;
    }

    if (tierRank(toTier) < tierRank(status.tier))
      await this.change(tx, userId, status.tier, toTier, 'refund', new Date());
  }

  // 上次到期評定留下的等級，不因之後退掉升級的訂單而降得更低；保級後才退掉那段期間的訂單，就照未達標降一級
  private async settledTier(
    tx: Tx,
    {
      createdAt,
      reason,
      toTier,
      userId,
    }: typeof memberTierHistory.$inferSelect,
  ): Promise<MemberTier> {
    if (reason === 'expired') return toTier;

    const points = await this.qualifyingPoints(
      tx,
      userId,
      createdAt,
      toExpiresAt(createdAt),
    );
    return points >= MEMBER_TIER_RETENTION_POINTS[toTier]
      ? toTier
      : MEMBER_TIERS[tierRank(toTier) - 1];
  }

  async expireDue(): Promise<{ downgraded: number; failed: number }> {
    const now = new Date();
    const due = await this.db
      .select({ userId: memberTierStatus.userId })
      .from(memberTierStatus)
      .where(lte(memberTierStatus.expiresAt, now));

    let downgraded = 0;
    let failed = 0;
    for (const { userId } of due)
      await this.db
        .transaction(async (tx) => {
          const status = await this.lockStatus(tx, userId);
          if (!status || status.expiresAt > now) return;

          const points = await this.qualifyingPoints(tx, userId, now);
          const qualified = tierForPoints(points);
          if (tierRank(qualified) > tierRank(status.tier))
            await this.change(
              tx,
              userId,
              status.tier,
              qualified,
              'qualified',
              now,
            );
          else if (points >= MEMBER_TIER_RETENTION_POINTS[status.tier])
            await this.change(
              tx,
              userId,
              status.tier,
              status.tier,
              'retained',
              now,
            );
          else {
            await this.change(
              tx,
              userId,
              status.tier,
              MEMBER_TIERS[tierRank(status.tier) - 1],
              'expired',
              now,
            );
            downgraded++;
          }
        })
        .catch((error: unknown) => {
          failed++;
          this.logger.error(`評定會員 ${userId} 的到期等級失敗`, error);
        });

    return { downgraded, failed };
  }

  async getMine(userId: string): Promise<MyMemberTierDto> {
    const now = new Date();
    const [[status], qualifyingPoints] = await Promise.all([
      this.db
        .select()
        .from(memberTierStatus)
        .where(eq(memberTierStatus.userId, userId)),
      this.qualifyingPoints(this.db, userId, now),
    ]);
    const { amountPerPoint, memberTierRenewalDiscount } = BRAND_CURRENCY_RULES;
    const tier = status?.tier ?? 'starter';
    const nextTier = MEMBER_TIERS[tierRank(tier) + 1] ?? null;
    const pointsToRetain = status ? await this.pointsToRetain(status) : null;
    const isRetentionDue =
      !!status &&
      status.expiresAt > now &&
      status.expiresAt < retentionReminderCutoff(now);

    return {
      tier,
      name: tierName(tier),
      starterName: tierName('starter'),
      expiresAt: status?.expiresAt ?? null,
      qualifyingPoints,
      nextTier,
      nextTierName: nextTier ? tierName(nextTier) : null,
      nextTierGift:
        nextTier && (await findMemberTierGift(this.db, userId, nextTier, now)),
      pointsToNextTier: nextTier
        ? Math.max(MEMBER_TIER_THRESHOLDS[nextTier] - qualifyingPoints, 0)
        : null,
      pointsToRetain,
      currency: BRAND_CURRENCY,
      amountPerPoint,
      amountToRetain:
        isRetentionDue && pointsToRetain
          ? pointsToRetain * amountPerPoint
          : null,
      gifts: MEMBER_TIERS.filter((giftTier) => giftTier !== 'starter').map(
        (giftTier) => ({
          tier: giftTier,
          name: tierName(giftTier),
          requiredPoints: MEMBER_TIER_THRESHOLDS[giftTier],
          retentionPoints: MEMBER_TIER_RETENTION_POINTS[giftTier],
          renewalGift: MEMBER_TIER_RENEWAL_GIFTS[giftTier],
        }),
      ),
      giftValidDays: EARNED_COUPON_VALID_DAYS,
      renewalDiscount: memberTierRenewalDiscount,
    };
  }

  async pointsToRetain({
    expiresAt,
    tier,
    userId,
  }: Pick<MemberTierStatus, 'expiresAt' | 'tier' | 'userId'>): Promise<number> {
    return Math.max(
      MEMBER_TIER_RETENTION_POINTS[tier] -
        (await this.qualifyingPoints(this.db, userId, expiresAt)),
      0,
    );
  }

  // 降級後升回原等級還差幾點，升回時送什麼
  async findReturnOffer(
    userId: string,
    tier: MemberTier,
  ): Promise<{ gift: MemberTierGift | null; points: number }> {
    const now = new Date();
    const [gift, points] = await Promise.all([
      findMemberTierGift(this.db, userId, tier, now),
      this.qualifyingPoints(this.db, userId, now),
    ]);

    return {
      gift,
      points: Math.max(MEMBER_TIER_THRESHOLDS[tier] - points, 0),
    };
  }

  private async lockStatus(tx: Tx, userId: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`member_tier:${userId}`}, 0))`,
    );
    const [status] = await tx
      .select()
      .from(memberTierStatus)
      .where(eq(memberTierStatus.userId, userId));

    return status;
  }

  private async change(
    tx: Tx,
    userId: string,
    fromTier: MemberTier,
    toTier: MemberTier,
    reason: MemberTierChangeReason,
    now: Date,
  ): Promise<void> {
    if (toTier === 'starter')
      await tx
        .delete(memberTierStatus)
        .where(eq(memberTierStatus.userId, userId));
    else {
      const period = {
        qualifiedAt: now,
        expiresAt: toExpiresAt(now),
        retentionRemindedAt: null,
      };
      await tx
        .insert(memberTierStatus)
        .values({ userId, tier: toTier, ...period })
        .onConflictDoUpdate({
          target: memberTierStatus.userId,
          set: { tier: toTier, ...period },
        });
    }
    await tx.insert(memberTierHistory).values({
      id: randomUUID(),
      userId,
      fromTier,
      toTier,
      reason,
      createdAt: now,
    });

    if (reason === 'qualified')
      await issueMemberTierGifts(tx, userId, { fromTier, toTier }, now);
    if (reason === 'retained')
      await issueMemberTierRenewalGift(tx, userId, toTier, now);
    if (reason === 'refund') await revokeMemberTierGifts(tx, userId, toTier);
  }
}
