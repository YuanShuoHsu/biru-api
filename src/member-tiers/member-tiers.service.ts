import { randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';

import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import {
  memberTierHistory,
  memberTierStatus,
  type MemberTier,
  type MemberTierChangeReason,
} from '../db/schema/member-tiers.js';
import { pointTransaction } from '../db/schema/points.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { toExpiresAt } from '../points/point-expiry.js';

import type { MyMemberTierDto } from './dto/my-member-tier.dto.js';
import {
  MEMBER_TIER_THRESHOLDS,
  MEMBER_TIERS,
  tierForPoints,
  tierRank,
} from './member-tiers.js';

type Tx = Pick<
  DrizzleDB,
  'delete' | 'execute' | 'insert' | 'select' | 'update'
>;

@Injectable()
export class MemberTiersService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  // earn 與收回它的 revoke 共用同一個 expiresAt（付款日一年後），所以兩者合計就是該時點前 12 個月起賺到的淨點數
  private async qualifyingPoints(
    db: Pick<DrizzleDB, 'select'>,
    userId: string,
    since: Date,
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
        ),
      );

    return points;
  }

  async upgrade(tx: Tx, userId: string): Promise<void> {
    const now = new Date();
    const status = await this.lockStatus(tx, userId);
    const current = status?.tier ?? 'kitten';
    const qualified = tierForPoints(
      await this.qualifyingPoints(tx, userId, now),
    );

    if (tierRank(qualified) > tierRank(current))
      await this.change(tx, userId, current, qualified, 'qualified', now);
  }

  // 以資格起算點為界：資格期間內舊點數滑出 12 個月不算，只修正被退款的消費造成的升級
  async reassessAfterRefund(tx: Tx, userId: string): Promise<void> {
    const status = await this.lockStatus(tx, userId);
    if (!status) return;

    const qualified = tierForPoints(
      await this.qualifyingPoints(tx, userId, status.qualifiedAt),
    );
    if (tierRank(qualified) < tierRank(status.tier))
      await this.change(
        tx,
        userId,
        status.tier,
        qualified,
        'refund',
        new Date(),
      );
  }

  async expireDue(): Promise<number> {
    const now = new Date();
    const due = await this.db
      .select({ userId: memberTierStatus.userId })
      .from(memberTierStatus)
      .where(lte(memberTierStatus.expiresAt, now));

    let downgraded = 0;
    for (const { userId } of due)
      await this.db.transaction(async (tx) => {
        const status = await this.lockStatus(tx, userId);
        if (!status || status.expiresAt > now) return;

        const qualified = tierForPoints(
          await this.qualifyingPoints(tx, userId, now),
        );
        if (tierRank(qualified) > tierRank(status.tier))
          await this.change(
            tx,
            userId,
            status.tier,
            qualified,
            'qualified',
            now,
          );
        else if (qualified === status.tier)
          await tx
            .update(memberTierStatus)
            .set({ qualifiedAt: now, expiresAt: toExpiresAt(now) })
            .where(eq(memberTierStatus.userId, userId));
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
      });

    return downgraded;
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
    const tier = status?.tier ?? 'kitten';
    const nextTier = MEMBER_TIERS[tierRank(tier) + 1] ?? null;

    return {
      tier,
      name:
        I18nContext.current<I18nTranslations>()?.t(
          `common.memberTiers.${tier}`,
        ) ?? tier,
      expiresAt: status?.expiresAt ?? null,
      qualifyingPoints,
      nextTier,
      pointsToNextTier: nextTier
        ? Math.max(MEMBER_TIER_THRESHOLDS[nextTier] - qualifyingPoints, 0)
        : null,
      pointsToRetain: status
        ? Math.max(MEMBER_TIER_THRESHOLDS[tier] - qualifyingPoints, 0)
        : null,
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
    if (toTier === 'kitten')
      await tx
        .delete(memberTierStatus)
        .where(eq(memberTierStatus.userId, userId));
    else {
      const period = { qualifiedAt: now, expiresAt: toExpiresAt(now) };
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
  }
}
