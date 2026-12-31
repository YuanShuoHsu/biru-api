import { randomUUID } from 'crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  EARNED_COUPON_VALID_DAYS,
  earnedCouponExpiresAt,
} from '../coupons/earned-coupons.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import {
  ORDER_TERMINAL_STATUSES,
  order,
  orderItem,
} from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  POINT_SETTING_ID,
  pointAllocation,
  pointSetting,
  pointTransaction,
  type PointTransaction,
} from '../db/schema/points.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';
import {
  MemberTiersService,
  type QualifyingPointsChange,
} from '../member-tiers/member-tiers.service.js';
import { isMemberSpending } from '../orders/counted-orders.js';
import { pointsSnapshotOf } from '../orders/points-snapshot.js';
import { findSelfCancellableOrders } from '../orders/self-cancellable-orders.js';

import { currencyRulesOf } from '../common/constants/currency-rules.js';
import {
  DAY_MS,
  platformDayNumber,
  platformMidnight,
} from '../common/constants/timezone.js';
import {
  applicableToOrganization,
  usableAtOpenStore,
  usableInCurrency,
  walletCouponUnexpired,
  withinCapacity,
  withinValidity,
} from '../common/utils/coupons.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  getOrganizationCurrency,
  getOrganizationIdBySlug,
} from '../common/utils/organizations.js';

import {
  badRequestError as couponBadRequestError,
  notFoundError as couponNotFoundError,
} from '../coupons/coupon-errors.js';
import { customerCouponMapper } from '../coupons/customer-coupon.js';
import type { UserCouponResponseDto } from '../coupons/dto/coupon-response.dto.js';

import type { AdjustPointsDto } from './dto/adjust-points.dto.js';
import { badRequestError, forbiddenError } from './point-errors.js';
import { toExpiresAt } from './point-expiry.js';
import {
  POINT_TRANSACTION_DATE_FILTER_FIELDS,
  POINT_TRANSACTION_ENUM_FILTER_FIELDS,
  POINT_TRANSACTION_NUMBER_FILTER_FIELDS,
  POINT_TRANSACTION_STRING_FILTER_FIELDS,
  type OrganizationPointTransactionQueryDto,
} from './dto/organization-point-transaction-query.dto.js';
import type { PointsPaginationQueryDto } from './dto/points-pagination-query.dto.js';
import type {
  ExpiringPointsDto,
  MyPointsDto,
  PointsCouponDto,
  PublicRedeemableCouponsDto,
  OrganizationPointTransactionDto,
  OrganizationPointTransactionListResponseDto,
  PointAdjustmentLimitDto,
} from './dto/points-response.dto.js';

const EXPIRING_SOON_DAYS = 30;

const EXPIRY_REMINDER_FIRST_DAY = 24;

const SETTLE_BATCH_SIZE = 1000;

const maxNonOwnerAdjustPoints = (currency: string) => {
  const { amountPerPoint, ownerOnlyAdjustmentAmount } =
    currencyRulesOf(currency);

  return Math.floor(ownerOnlyAdjustmentAmount / amountPerPoint);
};

const isOwnerRole = (memberRole: string) =>
  memberRole.split(',').some((role) => role.trim() === 'owner');

// 沒有快照的訂單只認啟用點數之後付款的，避免回溯補發整段歷史
const earnedFromSnapshotOr = <T>(snapshot: Column, current: Column) =>
  sql<T>`CASE WHEN ${order.amountPerPoint} IS NOT NULL THEN ${snapshot} WHEN ${order.paymentDate} >= ${pointSetting.pointsEnabledAt} THEN ${current} END`;

const EARN_AMOUNT_PER_POINT = earnedFromSnapshotOr<string | null>(
  order.amountPerPoint,
  pointSetting.amountPerPoint,
);

const IS_REWARD = sql<boolean>`${pointTransaction.type} = 'adjust' AND ${pointTransaction.adjustedBy} IS NULL`;
// 預購券由品牌販售，買券送的點數不算開發票的門市發放
const ISSUING_ORGANIZATION_ID = sql<
  string | null
>`CASE WHEN ${order.prepaidPlanId} IS NULL THEN ${order.sellerId} END`;
const EARN_SUBTOTAL = sql<string>`COALESCE(SUM(${orderItem.unitPrice} * ${orderItem.orderQuantity}), 0)`;

const expiringByPlatformDay = (
  lots: { expiresAt: Date; remainingPoints: number }[],
  balance: number,
): ExpiringPointsDto[] => {
  const days = new Map<number, ExpiringPointsDto>();
  for (const { expiresAt, remainingPoints } of lots) {
    const day = platformDayNumber(expiresAt.getTime());
    const group = days.get(day) ?? { expiresAt, points: 0 };
    group.points += remainingPoints;
    days.set(day, group);
  }

  let available = Math.max(balance, 0);
  return [...days.values()].flatMap(({ expiresAt, points }) => {
    const shown = Math.min(points, available);
    if (shown <= 0) return [];
    available -= shown;
    return [{ expiresAt, points: shown }];
  });
};

const LOT_CONSUMPTION_ORDER = [
  asc(pointTransaction.expiresAt),
  asc(pointTransaction.createdAt),
  asc(pointTransaction.id),
];

type LotAllocation = Omit<typeof pointAllocation.$inferInsert, 'id'>;

const toCents = (amount: string | null) => Math.round(Number(amount) * 100);

const earnedPoints = (
  subtotal: string,
  discount: string | null,
  amountPerPoint: string | null,
): number => {
  const centsPerPoint = toCents(amountPerPoint);

  return centsPerPoint > 0
    ? Math.floor((toCents(subtotal) - toCents(discount)) / centsPerPoint)
    : 0;
};

const expectedPointsFor = (
  subtotal: string,
  discount: string | null,
  amountPerPoint: string | null,
): number | null =>
  Number(amountPerPoint) > 0
    ? Math.max(earnedPoints(subtotal, discount, amountPerPoint), 0)
    : null;

const POINT_TRANSACTION_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  confirmationNumber: 'last',
  orderNumber: 'last',
  expiresAt: 'last',
  note: 'last',
  adjustedByEmail: 'last',
};

@Injectable()
export class PointsService {
  private readonly logger = new Logger(PointsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly memberTiers: MemberTiersService,
  ) {}

  async earnForOrder(
    tx: Pick<DrizzleDB, 'delete' | 'execute' | 'insert' | 'select' | 'update'>,
    orderId: string,
  ): Promise<void> {
    const {
      earns: [earn],
      settledOrderIds,
    } = await this.unrecordedEarns(tx, { orderId });
    await this.markPointsSettled(tx, settledOrderIds);
    if (!earn) return;

    await tx.insert(pointTransaction).values(earn).onConflictDoNothing();
    await this.settleDebts(tx, earn.userId);
    await this.memberTiers.upgrade(tx, earn.userId);
  }

  async withdrawUnusedEarn(
    tx: Pick<DrizzleDB, 'delete' | 'execute' | 'insert' | 'select' | 'update'>,
    orderId: string,
  ): Promise<void> {
    await tx
      .update(order)
      .set({ pointsSettledAt: null })
      .where(eq(order.id, orderId));

    const revoked = alias(pointTransaction, 'revoked');

    const [withdrawn] = await tx
      .delete(pointTransaction)
      .where(
        and(
          eq(pointTransaction.orderId, orderId),
          eq(pointTransaction.type, 'earn'),
          eq(pointTransaction.remainingPoints, pointTransaction.points),
          notExists(
            tx
              .select({ id: revoked.id })
              .from(revoked)
              .where(
                and(eq(revoked.orderId, orderId), eq(revoked.type, 'revoke')),
              ),
          ),
        ),
      )
      .returning({
        expiresAt: pointTransaction.expiresAt,
        points: pointTransaction.points,
        userId: pointTransaction.userId,
      });
    if (withdrawn)
      await this.memberTiers.reassessAfterRefund(tx, withdrawn.userId, [
        { expiresAt: withdrawn.expiresAt, points: -withdrawn.points },
      ]);
  }

  async revokeForCancelledOrder(
    tx: Pick<DrizzleDB, 'delete' | 'execute' | 'insert' | 'select' | 'update'>,
    orderId: string,
  ): Promise<void> {
    const [earned] = await tx
      .select({ id: pointTransaction.id })
      .from(pointTransaction)
      .where(
        and(
          eq(pointTransaction.orderId, orderId),
          eq(pointTransaction.type, 'earn'),
        ),
      )
      .limit(1);
    if (!earned) return;

    await this.revokeForOrder(tx, {
      kind: 'cancel',
      orderBecomesTerminal: true,
      orderId,
      refundedRatio: 1,
    });
  }

  private async unrecordedEarns(
    db: Pick<DrizzleDB, 'select'>,
    scope: { organizationId: string } | { orderId: string },
  ) {
    const unrecorded = await db
      .select({
        amountPerPoint: EARN_AMOUNT_PER_POINT,
        discount: order.discount,
        orderId: order.id,
        organizationId: ISSUING_ORGANIZATION_ID,
        paymentDate: order.paymentDate,
        recorded: sql<boolean>`bool_or(${pointTransaction.id} IS NOT NULL)`,
        isMemberSpending: sql<boolean>`${isMemberSpending}`,
        subtotal: EARN_SUBTOTAL,
        userId: order.userId,
      })
      .from(order)
      .leftJoin(pointSetting, eq(pointSetting.id, POINT_SETTING_ID))
      .leftJoin(orderItem, eq(orderItem.orderId, order.id))
      .leftJoin(
        pointTransaction,
        and(
          eq(pointTransaction.orderId, order.id),
          eq(pointTransaction.type, 'earn'),
        ),
      )
      .where(
        and(
          'orderId' in scope
            ? eq(order.id, scope.orderId)
            : eq(order.sellerId, scope.organizationId),
          isNotNull(order.userId),
          'orderId' in scope ? undefined : isNull(order.pointsSettledAt),
          isNotNull(order.paymentDate),
          notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
        ),
      )
      .groupBy(order.id, pointSetting.id);

    const earns = unrecorded.flatMap((row) => {
      const points = earnedPoints(
        row.subtotal,
        row.discount,
        row.amountPerPoint,
      );
      if (row.recorded || !row.isMemberSpending || points <= 0) return [];

      return [
        {
          id: randomUUID(),
          expiresAt: toExpiresAt(row.paymentDate!),
          orderId: row.orderId,
          organizationId: row.organizationId,
          points,
          remainingPoints: points,
          type: 'earn' as const,
          userId: row.userId!,
        },
      ];
    });

    return { earns, settledOrderIds: unrecorded.map((row) => row.orderId) };
  }

  private async markPointsSettled(
    db: Pick<DrizzleDB, 'update'>,
    orderIds: string[],
  ): Promise<void> {
    for (let start = 0; start < orderIds.length; start += SETTLE_BATCH_SIZE)
      await db
        .update(order)
        // 補蓋章不能改到更新時間，否則舊訂單會跑到已完成看板最前面，推播訂閱也會被延後清除
        .set({
          pointsSettledAt: new Date(),
          updatedAt: sql`${order.updatedAt}`,
        })
        .where(
          and(
            inArray(order.id, orderIds.slice(start, start + SETTLE_BATCH_SIZE)),
            isNotNull(order.paymentDate),
          ),
        );
  }

  private async syncEarned(scope: { organizationId: string }): Promise<void> {
    const { earns, settledOrderIds } = await this.unrecordedEarns(
      this.db,
      scope,
    );
    for (const userId of new Set(earns.map((earn) => earn.userId)))
      await this.db.transaction(async (tx) => {
        await tx
          .insert(pointTransaction)
          .values(earns.filter((earn) => earn.userId === userId))
          .onConflictDoNothing();
        await this.settleDebts(tx, userId);
        await this.memberTiers.upgrade(tx, userId);
      });
    await this.markPointsSettled(this.db, settledOrderIds);

    const revoked = alias(pointTransaction, 'revoked');

    const revocable = await this.db
      .select({
        id: pointTransaction.id,
        orderId: order.id,
        orderStatus: order.orderStatus,
        points: pointTransaction.points,
        remainingPoints: pointTransaction.remainingPoints,
        userId: pointTransaction.userId,
      })
      .from(pointTransaction)
      .innerJoin(order, eq(pointTransaction.orderId, order.id))
      .leftJoin(
        revoked,
        and(eq(revoked.orderId, order.id), eq(revoked.type, 'revoke')),
      )
      .where(
        and(
          eq(order.sellerId, scope.organizationId),
          eq(pointTransaction.type, 'earn'),
          gte(pointTransaction.remainingPoints, 0),
          isNull(revoked.id),
          or(
            inArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
            isNull(order.paymentDate),
          ),
        ),
      );
    if (revocable.length === 0) return;

    const removable = revocable.filter((r) => r.remainingPoints === r.points);
    const drainableOrderIds = revocable
      .filter(
        (r) =>
          r.remainingPoints !== r.points &&
          ORDER_TERMINAL_STATUSES.some((status) => status === r.orderStatus),
      )
      .map((r) => r.orderId);

    for (const userId of new Set(removable.map((r) => r.userId)))
      await this.db.transaction(async (tx) => {
        const removed = await tx
          .delete(pointTransaction)
          .where(
            and(
              inArray(
                pointTransaction.id,
                removable.filter((r) => r.userId === userId).map((r) => r.id),
              ),
              eq(pointTransaction.remainingPoints, pointTransaction.points),
            ),
          )
          .returning({
            expiresAt: pointTransaction.expiresAt,
            points: pointTransaction.points,
          });
        if (removed.length > 0)
          await this.memberTiers.reassessAfterRefund(
            tx,
            userId,
            removed.map(({ expiresAt, points }) => ({
              expiresAt,
              points: -points,
            })),
          );
      });
    for (const orderId of drainableOrderIds)
      await this.db.transaction((tx) =>
        this.revokeForOrder(tx, {
          kind: 'cancel',
          orderBecomesTerminal: true,
          orderId,
          refundedRatio: 1,
        }),
      );
  }

  private lockPoints(
    tx: Pick<DrizzleDB, 'select'>,
    userId: string,
    orderId?: string,
  ) {
    return tx
      .select({
        id: pointTransaction.id,
        createdAt: pointTransaction.createdAt,
        expiresAt: pointTransaction.expiresAt,
        orderId: pointTransaction.orderId,
        organizationId: pointTransaction.organizationId,
        points: pointTransaction.points,
        remainingPoints: pointTransaction.remainingPoints,
        type: pointTransaction.type,
      })
      .from(pointTransaction)
      .where(
        and(
          eq(pointTransaction.userId, userId),
          or(
            and(this.notExpired(), ne(pointTransaction.remainingPoints, 0)),
            orderId ? eq(pointTransaction.orderId, orderId) : undefined,
            orderId
              ? inArray(
                  pointTransaction.id,
                  tx
                    .select({ id: pointAllocation.sourceTransactionId })
                    .from(pointAllocation)
                    .where(
                      inArray(
                        pointAllocation.consumerTransactionId,
                        tx
                          .select({ id: pointTransaction.id })
                          .from(pointTransaction)
                          .where(eq(pointTransaction.orderId, orderId)),
                      ),
                    ),
                )
              : undefined,
          ),
        ),
      )
      .orderBy(...LOT_CONSUMPTION_ORDER)
      .for('update');
  }

  private async settleDebts(
    tx: Pick<DrizzleDB, 'insert' | 'select' | 'update'>,
    userId: string,
  ): Promise<void> {
    const rows = await this.lockPoints(tx, userId);

    const lots = rows.filter((row) => row.remainingPoints > 0);
    const debts = [];
    for (const row of rows.filter((row) => row.remainingPoints < 0))
      debts.push(
        row.type === 'earn'
          ? {
              ...row,
              id: await this.separateLegacyDebt(tx, { ...row, userId }),
            }
          : row,
      );
    debts.sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
    const settled = new Map<string, number>();
    const allocations: LotAllocation[] = [];
    for (const debt of debts)
      for (const lot of lots) {
        if (debt.remainingPoints === 0) break;
        if (lot.remainingPoints <= 0) continue;
        const consumed = Math.min(lot.remainingPoints, -debt.remainingPoints);
        lot.remainingPoints -= consumed;
        debt.remainingPoints += consumed;
        settled.set(lot.id, lot.remainingPoints);
        settled.set(debt.id, debt.remainingPoints);
        allocations.push({
          consumerTransactionId: debt.id,
          kind: 'settle',
          points: consumed,
          sourceOrganizationId: lot.organizationId,
          sourceTransactionId: lot.id,
          userId,
        });
      }

    for (const [id, remainingPoints] of settled)
      await tx
        .update(pointTransaction)
        .set({ remainingPoints, updatedAt: new Date() })
        .where(eq(pointTransaction.id, id));
    await this.recordAllocations(tx, allocations);
  }

  private async recordAllocations(
    tx: Pick<DrizzleDB, 'insert'>,
    allocations: LotAllocation[],
  ): Promise<void> {
    if (allocations.length === 0) return;

    await tx
      .insert(pointAllocation)
      .values(
        allocations.map((allocation) => ({ id: randomUUID(), ...allocation })),
      );
  }

  private async separateLegacyDebt(
    tx: Pick<DrizzleDB, 'insert' | 'select' | 'update'>,
    earn: Pick<
      PointTransaction,
      | 'id'
      | 'expiresAt'
      | 'orderId'
      | 'organizationId'
      | 'points'
      | 'remainingPoints'
      | 'userId'
    >,
  ): Promise<string> {
    if (!earn.orderId || (await this.revokedForOrder(tx, earn.orderId)) > 0)
      return earn.id;

    const id = randomUUID();
    await tx.insert(pointTransaction).values({
      id,
      expiresAt: earn.expiresAt,
      orderId: earn.orderId,
      organizationId: earn.organizationId,
      points: -earn.points,
      remainingPoints: earn.remainingPoints,
      type: 'revoke',
      userId: earn.userId,
    });
    await tx
      .update(pointTransaction)
      .set({ remainingPoints: 0, updatedAt: new Date() })
      .where(eq(pointTransaction.id, earn.id));

    return id;
  }

  async revokeForOrder(
    tx: Pick<DrizzleDB, 'delete' | 'execute' | 'insert' | 'select' | 'update'>,
    options: {
      kind?: 'cancel' | 'revoke';
      orderBecomesTerminal: boolean;
      orderId: string;
      refundedRatio: number;
    },
  ): Promise<void> {
    const changes = await this.revokeOrderPoints(tx, options);

    const [buyer] = await tx
      .select({ userId: order.userId })
      .from(order)
      .where(eq(order.id, options.orderId));
    if (!buyer?.userId) return;

    await this.memberTiers.reassessAfterRefund(tx, buyer.userId, changes);
    await this.memberTiers.upgrade(tx, buyer.userId);
  }

  private async revokeOrderPoints(
    tx: Pick<DrizzleDB, 'delete' | 'insert' | 'select' | 'update'>,
    {
      kind = 'revoke',
      orderBecomesTerminal,
      orderId,
      refundedRatio,
    }: {
      kind?: 'cancel' | 'revoke';
      orderBecomesTerminal: boolean;
      orderId: string;
      refundedRatio: number;
    },
  ): Promise<QualifyingPointsChange[]> {
    const [buyer] = await tx
      .select({ userId: order.userId })
      .from(order)
      .where(eq(order.id, orderId));
    if (buyer?.userId) await this.lockPoints(tx, buyer.userId, orderId);

    const [earned] = await tx
      .select({
        id: pointTransaction.id,
        expiresAt: pointTransaction.expiresAt,
        organizationId: pointTransaction.organizationId,
        points: pointTransaction.points,
        remainingPoints: pointTransaction.remainingPoints,
        userId: pointTransaction.userId,
      })
      .from(pointTransaction)
      .where(
        and(
          eq(pointTransaction.orderId, orderId),
          eq(pointTransaction.type, 'earn'),
        ),
      )
      .for('update');

    if (!earned) {
      if (orderBecomesTerminal) {
        const pendingRevokes = and(
          eq(pointTransaction.orderId, orderId),
          eq(pointTransaction.type, 'revoke'),
        );
        const revokes = await tx
          .select({
            id: pointTransaction.id,
            expiresAt: pointTransaction.expiresAt,
            points: pointTransaction.points,
            remainingPoints: pointTransaction.remainingPoints,
          })
          .from(pointTransaction)
          .where(pendingRevokes);
        if (revokes.length === 0) return [];

        const settled = await tx
          .delete(pointAllocation)
          .where(
            inArray(
              pointAllocation.consumerTransactionId,
              revokes.map(({ id }) => id),
            ),
          )
          .returning({
            points: pointAllocation.points,
            sourceTransactionId: pointAllocation.sourceTransactionId,
          });
        const unrestored =
          revokes.reduce(
            (sum, { points, remainingPoints }) =>
              sum + remainingPoints - points,
            0,
          ) - settled.reduce((sum, { points }) => sum + points, 0);
        if (unrestored > 0)
          this.logger.warn(
            `訂單 ${orderId} 的收回列刪除前已抵扣 ${unrestored} 點但沒有扣點明細，無法退回會員 ${buyer?.userId}`,
          );
        for (const { points, sourceTransactionId } of settled)
          await tx
            .update(pointTransaction)
            .set({
              remainingPoints: sql`${pointTransaction.remainingPoints} + ${points}`,
              updatedAt: new Date(),
            })
            .where(eq(pointTransaction.id, sourceTransactionId));
        await tx.delete(pointTransaction).where(pendingRevokes);
        if (settled.length > 0 && buyer?.userId)
          await this.settleDebts(tx, buyer.userId);

        return revokes.map(({ expiresAt, points }) => ({
          expiresAt,
          points: -points,
        }));
      }

      const pending = await this.calculatePendingEarn(tx, orderId);
      if (!pending || pending.points <= 0) return [];

      const revoking =
        Math.round(pending.points * refundedRatio) -
        (await this.revokedForOrder(tx, orderId));
      if (revoking <= 0) return [];

      await tx.insert(pointTransaction).values({
        id: randomUUID(),
        expiresAt: pending.expiresAt,
        orderId,
        organizationId: pending.organizationId,
        points: -revoking,
        remainingPoints: -revoking,
        type: 'revoke',
        userId: pending.userId,
      });
      await this.settleDebts(tx, pending.userId);

      return [{ expiresAt: pending.expiresAt, points: -revoking }];
    }

    const changes: QualifyingPointsChange[] = [];
    if (
      earned.remainingPoints < 0 &&
      (await this.separateLegacyDebt(tx, { ...earned, orderId })) !== earned.id
    )
      changes.push({ expiresAt: earned.expiresAt, points: -earned.points });

    const revoking =
      (orderBecomesTerminal
        ? earned.points
        : Math.round(earned.points * refundedRatio)) -
      (await this.revokedForOrder(tx, orderId));
    if (revoking <= 0) return changes;

    const deductible = Math.max(earned.remainingPoints, 0);
    const deducted = Math.min(deductible, revoking);

    if (deducted > 0)
      await tx
        .update(pointTransaction)
        .set({
          remainingPoints: earned.remainingPoints - deducted,
          updatedAt: new Date(),
        })
        .where(eq(pointTransaction.id, earned.id));

    const revokeId = randomUUID();
    await tx.insert(pointTransaction).values({
      id: revokeId,
      expiresAt: earned.expiresAt,
      orderId,
      organizationId: earned.organizationId,
      points: -revoking,
      // 已被兌換掉而收不回來的部分掛在這裡，餘額因此可能為負
      remainingPoints: -(revoking - deducted),
      type: 'revoke',
      userId: earned.userId,
    });
    if (deducted > 0)
      await this.recordAllocations(tx, [
        {
          consumerTransactionId: revokeId,
          kind,
          points: deducted,
          sourceOrganizationId: earned.organizationId,
          sourceTransactionId: earned.id,
          userId: earned.userId,
        },
      ]);
    if (deducted < revoking) await this.settleDebts(tx, earned.userId);

    return [...changes, { expiresAt: earned.expiresAt, points: -revoking }];
  }

  private async revokedForOrder(
    tx: Pick<DrizzleDB, 'select'>,
    orderId: string,
  ): Promise<number> {
    return (await this.revokedPoints(tx, [orderId])).get(orderId) ?? 0;
  }

  private async revokedPoints(
    db: Pick<DrizzleDB, 'select'>,
    orderIds: string[],
  ): Promise<Map<string | null, number>> {
    const rows = await db
      .select({
        orderId: pointTransaction.orderId,
        revoked:
          sql<number>`-COALESCE(SUM(${pointTransaction.points}), 0)`.mapWith(
            Number,
          ),
      })
      .from(pointTransaction)
      .where(
        and(
          inArray(pointTransaction.orderId, orderIds),
          eq(pointTransaction.type, 'revoke'),
        ),
      )
      .groupBy(pointTransaction.orderId);

    return new Map(rows.map(({ orderId, revoked }) => [orderId, revoked]));
  }

  /** 尚未 lazy 入點的訂單，依付款當下的快照算出它應得多少點 */
  private async calculatePendingEarn(
    tx: Pick<DrizzleDB, 'select'>,
    orderId: string,
  ): Promise<{
    expiresAt: Date | null;
    organizationId: string | null;
    points: number;
    userId: string;
  } | null> {
    const [found] = await tx
      .select({
        amountPerPoint: EARN_AMOUNT_PER_POINT,
        discount: order.discount,
        organizationId: ISSUING_ORGANIZATION_ID,
        paymentDate: order.paymentDate,
        isMemberSpending: sql<boolean>`${isMemberSpending}`,
        subtotal: EARN_SUBTOTAL,
        userId: order.userId,
      })
      .from(order)
      .leftJoin(pointSetting, eq(pointSetting.id, POINT_SETTING_ID))
      .leftJoin(orderItem, eq(orderItem.orderId, order.id))
      .where(eq(order.id, orderId))
      .groupBy(order.id, pointSetting.id);

    if (!found?.userId || !found.isMemberSpending) return null;

    if (!Number(found.amountPerPoint)) return null;

    return {
      expiresAt: found.paymentDate ? toExpiresAt(found.paymentDate) : null,
      organizationId: found.organizationId,
      points: earnedPoints(
        found.subtotal,
        found.discount,
        found.amountPerPoint,
      ),
      userId: found.userId,
    };
  }

  async expectedPoints(orderIds: string[]): Promise<Map<string, number>> {
    if (orderIds.length === 0) return new Map();

    const rows = await this.db
      .select({
        amountPerPoint: EARN_AMOUNT_PER_POINT,
        currency: organization.currency,
        discount: order.discount,
        isPaid: sql<boolean>`${isNotNull(order.paymentDate)}`,
        orderId: order.id,
        subtotal: EARN_SUBTOTAL,
      })
      .from(order)
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .leftJoin(pointSetting, eq(pointSetting.id, POINT_SETTING_ID))
      .leftJoin(orderItem, eq(orderItem.orderId, order.id))
      .where(
        and(
          inArray(order.id, orderIds),
          isNotNull(order.userId),
          isMemberSpending,
          notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
        ),
      )
      .groupBy(order.id, organization.id, pointSetting.id);

    const revoked = await this.revokedPoints(this.db, orderIds);

    return new Map(
      rows.flatMap((row) => {
        const points = expectedPointsFor(
          row.subtotal,
          row.discount,
          row.isPaid
            ? row.amountPerPoint
            : pointsSnapshotOf(row.currency).amountPerPoint,
        );

        return points === null
          ? []
          : [
              [
                row.orderId,
                Math.max(points - (revoked.get(row.orderId) ?? 0), 0),
              ] as const,
            ];
      }),
    );
  }

  estimatePoints(subtotal: number, discount: number, currency: string): number {
    return Math.max(
      earnedPoints(
        subtotal.toFixed(2),
        discount.toFixed(2),
        pointsSnapshotOf(currency).amountPerPoint,
      ),
      0,
    );
  }

  private notExpired() {
    return or(
      isNull(pointTransaction.expiresAt),
      gt(pointTransaction.expiresAt, new Date()),
      lt(pointTransaction.remainingPoints, 0),
    );
  }

  private balance() {
    return sql<number>`COALESCE(SUM(${pointTransaction.remainingPoints}) FILTER (WHERE ${this.notExpired()}), 0)`.mapWith(
      Number,
    );
  }

  private expiringLots(userIds: string[]) {
    return this.db
      .select({
        id: pointTransaction.id,
        expiresAt: sql<Date>`${pointTransaction.expiresAt}`.mapWith(
          pointTransaction.expiresAt,
        ),
        remainingPoints: pointTransaction.remainingPoints,
        userId: pointTransaction.userId,
      })
      .from(pointTransaction)
      .where(
        and(
          inArray(pointTransaction.userId, userIds),
          gt(pointTransaction.remainingPoints, 0),
          this.notExpired(),
          lt(
            pointTransaction.expiresAt,
            new Date(
              platformMidnight(Date.now()) + (EXPIRING_SOON_DAYS + 1) * DAY_MS,
            ),
          ),
        ),
      )
      .orderBy(asc(pointTransaction.expiresAt));
  }

  async findAllForOrganization(
    organizationSlug: string,
    query: OrganizationPointTransactionQueryDto = {},
  ): Promise<OrganizationPointTransactionListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const adjuster = alias(user, 'adjuster');
    const expiresAt =
      sql<Date | null>`case when ${pointTransaction.points} > 0 then ${pointTransaction.expiresAt} end`.mapWith(
        pointTransaction.expiresAt,
      );
    const fieldMap: Record<string, Column | SQL> = {
      userEmail: user.email,
      userName: user.name,
      confirmationNumber: order.confirmationNumber,
      orderNumber: order.orderNumber,
      note: pointTransaction.note,
      adjustedByEmail: adjuster.email,
      type: sql`${pointTransaction.type}::text`,
      points: pointTransaction.points,
      remainingPoints: pointTransaction.remainingPoints,
      createdAt: pointTransaction.createdAt,
      expiresAt,
    };

    const orderBy = [
      ...(sortBy
        ? [
            orderByDirection(
              fieldMap[sortBy],
              sortDirection,
              POINT_TRANSACTION_SORT_NULLS[sortBy],
            ),
          ]
        : []),
      desc(pointTransaction.createdAt),
      desc(pointTransaction.id),
    ];

    const where = and(
      eq(pointTransaction.organizationId, organizationId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            POINT_TRANSACTION_STRING_FILTER_FIELDS,
            POINT_TRANSACTION_DATE_FILTER_FIELDS,
            POINT_TRANSACTION_ENUM_FILTER_FIELDS,
            POINT_TRANSACTION_NUMBER_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: POINT_TRANSACTION_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(user.name, `%${escapeLike(value)}%`),
          ilike(order.orderNumber, `%${escapeLike(value)}%`),
          ilike(order.confirmationNumber, `%${escapeLike(value)}%`),
          ilike(pointTransaction.note, `%${escapeLike(value)}%`),
          ilike(adjuster.email, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(pointTransaction.createdAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: pointTransaction.id,
          createdAt: pointTransaction.createdAt,
          expiresAt,
          isReward: IS_REWARD,
          orderId: pointTransaction.orderId,
          note: pointTransaction.note,
          confirmationNumber: order.confirmationNumber,
          orderNumber: order.orderNumber,
          points: pointTransaction.points,
          remainingPoints: pointTransaction.remainingPoints,
          type: pointTransaction.type,
          userEmail: user.email,
          userName: user.name,
          adjustedByName: adjuster.name,
          adjustedByEmail: adjuster.email,
        })
        .from(pointTransaction)
        .innerJoin(user, eq(pointTransaction.userId, user.id))
        .leftJoin(order, eq(pointTransaction.orderId, order.id))
        .leftJoin(adjuster, eq(pointTransaction.adjustedBy, adjuster.id))
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(pointTransaction)
        .innerJoin(user, eq(pointTransaction.userId, user.id))
        .leftJoin(order, eq(pointTransaction.orderId, order.id))
        .leftJoin(adjuster, eq(pointTransaction.adjustedBy, adjuster.id))
        .where(where),
    ]);

    return { data, total };
  }

  private async isCustomerOf(
    organizationId: string,
    userId: string,
  ): Promise<boolean> {
    const [paidOrder] = await this.db
      .select({ id: order.id })
      .from(order)
      .where(
        and(
          eq(order.sellerId, organizationId),
          eq(order.userId, userId),
          isNotNull(order.paymentDate),
          isNull(order.prepaidPlanId),
        ),
      )
      .limit(1);
    if (paidOrder) return true;
    const [transaction] = await this.db
      .select({ id: pointTransaction.id })
      .from(pointTransaction)
      .where(
        and(
          eq(pointTransaction.organizationId, organizationId),
          eq(pointTransaction.userId, userId),
        ),
      )
      .limit(1);
    return !!transaction;
  }

  async getAdjustmentLimit(
    organizationId: string,
    memberRole: string,
  ): Promise<PointAdjustmentLimitDto> {
    return {
      ownerOnlyAbovePoints: isOwnerRole(memberRole)
        ? null
        : maxNonOwnerAdjustPoints(
            await getOrganizationCurrency(this.db, organizationId),
          ),
    };
  }

  async adjustForOrganization(
    organizationSlug: string,
    { email, note, points }: AdjustPointsDto,
    adjustedBy: string,
    adjusterRole: string,
  ): Promise<OrganizationPointTransactionDto> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );
    const { ownerOnlyAbovePoints } = await this.getAdjustmentLimit(
      organizationId,
      adjusterRole,
    );
    if (
      ownerOnlyAbovePoints !== null &&
      Math.abs(points) > ownerOnlyAbovePoints
    )
      throw forbiddenError('adjustOwnerOnly', {
        maxPoints: ownerOnlyAbovePoints,
      });

    const [target, adjuster] = await Promise.all([
      this.db.query.user.findFirst({
        where: eq(user.email, email.trim().toLowerCase()),
      }),
      this.db.query.user.findFirst({
        columns: { email: true, name: true },
        where: eq(user.id, adjustedBy),
      }),
    ]);
    if (!target) throw couponNotFoundError('memberNotFound');
    if (target.id === adjustedBy) throw badRequestError('adjustSelf');
    if (!(await this.isCustomerOf(organizationId, target.id)))
      throw couponNotFoundError('memberNotFound');

    const created = await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`points_adjust:${organizationId}:${target.id}`}, 0))`,
      );
      if (ownerOnlyAbovePoints !== null) {
        const [{ adjustedToday }] = await tx
          .select({
            adjustedToday: sql<number>`COALESCE(SUM(ABS(${pointTransaction.points})), 0)::int`,
          })
          .from(pointTransaction)
          .where(
            and(
              eq(pointTransaction.organizationId, organizationId),
              eq(pointTransaction.userId, target.id),
              eq(pointTransaction.type, 'adjust'),
              isNotNull(pointTransaction.adjustedBy),
              gte(
                pointTransaction.createdAt,
                new Date(platformMidnight(Date.now())),
              ),
            ),
          );
        if (adjustedToday + Math.abs(points) > ownerOnlyAbovePoints)
          throw forbiddenError('adjustOwnerOnly', {
            maxPoints: ownerOnlyAbovePoints,
          });
      }

      const adjustId = randomUUID();
      const allocations: LotAllocation[] = [];
      if (points < 0) {
        const holdings = await tx
          .select({
            id: pointTransaction.id,
            remainingPoints: pointTransaction.remainingPoints,
          })
          .from(pointTransaction)
          .where(
            and(
              eq(pointTransaction.userId, target.id),
              eq(pointTransaction.organizationId, organizationId),
              inArray(pointTransaction.type, ['earn', 'revoke', 'adjust']),
              this.notExpired(),
            ),
          )
          .orderBy(...LOT_CONSUMPTION_ORDER)
          .for('update');

        const balance = holdings.reduce(
          (sum, row) => sum + row.remainingPoints,
          0,
        );
        if (balance < -points)
          throw badRequestError('adjustInsufficient', {
            available: Math.max(balance, 0),
          });

        let deficit = -points;
        for (const holding of holdings) {
          if (deficit === 0) break;
          if (holding.remainingPoints <= 0) continue;
          const consumed = Math.min(holding.remainingPoints, deficit);
          await tx
            .update(pointTransaction)
            .set({
              remainingPoints: holding.remainingPoints - consumed,
              updatedAt: new Date(),
            })
            .where(eq(pointTransaction.id, holding.id));
          allocations.push({
            consumerTransactionId: adjustId,
            kind: 'adjust',
            points: consumed,
            sourceOrganizationId: organizationId,
            sourceTransactionId: holding.id,
            userId: target.id,
          });
          deficit -= consumed;
        }
      }

      const [row] = await tx
        .insert(pointTransaction)
        .values({
          id: adjustId,
          adjustedBy,
          createdAt: new Date(),
          expiresAt: points > 0 ? toExpiresAt(new Date()) : null,
          note: note.trim(),
          organizationId,
          points,
          remainingPoints: Math.max(points, 0),
          type: 'adjust',
          userId: target.id,
        })
        .returning();
      await this.recordAllocations(tx, allocations);
      if (points > 0) await this.settleDebts(tx, target.id);

      return row;
    });

    return {
      id: created.id,
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
      isReward: false,
      note: created.note,
      orderId: null,
      confirmationNumber: null,
      orderNumber: null,
      points: created.points,
      remainingPoints: created.remainingPoints,
      type: created.type,
      userEmail: target.email,
      userName: target.name,
      adjustedByName: adjuster?.name ?? null,
      adjustedByEmail: adjuster?.email ?? null,
    };
  }

  async issueReward(
    tx: Pick<DrizzleDB, 'insert' | 'select' | 'update'>,
    {
      note,
      organizationId,
      points,
      userId,
    }: {
      note: string;
      organizationId: string | null;
      points: number;
      userId: string;
    },
  ): Promise<string> {
    const id = randomUUID();
    const createdAt = new Date();
    await tx.insert(pointTransaction).values({
      id,
      createdAt,
      expiresAt: toExpiresAt(createdAt),
      note,
      organizationId,
      points,
      remainingPoints: points,
      type: 'adjust',
      userId,
    });
    await this.settleDebts(tx, userId);

    return id;
  }

  async withdrawReward(
    tx: Pick<DrizzleDB, 'insert' | 'select' | 'update'>,
    rewardId: string,
    note: string,
  ): Promise<void> {
    const [owner] = await tx
      .select({ userId: pointTransaction.userId })
      .from(pointTransaction)
      .where(eq(pointTransaction.id, rewardId));
    if (!owner) return;
    const { userId } = owner;
    await this.lockPoints(tx, userId);

    const [reward] = await tx
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, rewardId))
      .for('update');
    if (!reward) return;

    const { organizationId, points } = reward;
    const deducted = Math.max(reward.remainingPoints, 0);
    if (deducted)
      await tx
        .update(pointTransaction)
        .set({ remainingPoints: 0, updatedAt: new Date() })
        .where(eq(pointTransaction.id, rewardId));

    const withdrawalId = randomUUID();
    await tx.insert(pointTransaction).values({
      id: withdrawalId,
      createdAt: new Date(),
      note,
      organizationId,
      points: -points,
      // 已被兌換掉而收不回來的部分掛在這裡，餘額因此可能為負
      remainingPoints: deducted - points,
      type: 'adjust',
      userId,
    });
    if (deducted)
      await this.recordAllocations(tx, [
        {
          consumerTransactionId: withdrawalId,
          kind: 'adjust',
          points: deducted,
          sourceOrganizationId: organizationId,
          sourceTransactionId: rewardId,
          userId,
        },
      ]);
    if (deducted < points) await this.settleDebts(tx, userId);
  }

  private findRedeemables(
    userId: string | null,
    ...conditions: (SQL | undefined)[]
  ) {
    return this.db.query.coupon.findMany({
      where: and(
        eq(coupon.isActive, true),
        isNotNull(coupon.pointsCost),
        usableAtOpenStore(),
        withinCapacity(),
        withinValidity(),
        userId === null
          ? undefined
          : or(
              isNull(coupon.perUserLimit),
              sql`(SELECT COUNT(*) FROM ${userCoupon} AS "uc" WHERE "uc"."coupon_id" = ${coupon.id} AND "uc"."user_id" = ${userId} AND "uc"."source" = 'redeemed') < ${coupon.perUserLimit}`,
            ),
        ...conditions,
      ),
      orderBy: [asc(coupon.pointsCost)],
    });
  }

  async findRedeemableAt(
    organizationId: string,
    userId: string,
  ): Promise<
    Pick<
      MyPointsDto,
      'balance' | 'redeemableCoupons' | 'redeemedCouponValidDays'
    >
  > {
    const currency = await getOrganizationCurrency(this.db, organizationId);
    const [[{ balance }], redeemables] = await Promise.all([
      this.db
        .select({ balance: this.balance() })
        .from(pointTransaction)
        .where(eq(pointTransaction.userId, userId)),
      this.findRedeemables(
        userId,
        applicableToOrganization(organizationId),
        usableInCurrency(currency),
      ),
    ]);
    const toCustomerCoupon = await customerCouponMapper(this.db, redeemables);

    return {
      balance,
      redeemableCoupons: redeemables.map((c) => ({
        ...toCustomerCoupon(c),
        pointsCost: c.pointsCost!,
      })),
      redeemedCouponValidDays: EARNED_COUPON_VALID_DAYS,
    };
  }

  private async findRedeemableCoupons(
    userId: string | null,
  ): Promise<PointsCouponDto[]> {
    const redeemables = await this.findRedeemables(userId);
    const applicableIds = [
      ...new Set(redeemables.flatMap((c) => c.applicableOrganizationIds || [])),
    ];
    const applicableOrgs = applicableIds.length
      ? await this.db
          .select({ id: organization.id, name: organization.name })
          .from(organization)
          .where(inArray(organization.id, applicableIds))
          .orderBy(asc(organization.createdAt))
      : [];
    const names = new Map(applicableOrgs.map((row) => [row.id, row.name]));
    const orderedOrgIds = [...names.keys()];
    const toCustomerCoupon = await customerCouponMapper(this.db, redeemables);

    return redeemables.map((c) => ({
      ...toCustomerCoupon(c),
      pointsCost: c.pointsCost!,
      applicableOrganizationNames: c.applicableOrganizationIds
        ? orderedOrgIds
            .filter((id) => c.applicableOrganizationIds?.includes(id))
            .map((id) => names.get(id) || '')
        : null,
    }));
  }

  async findPublicRedeemables(): Promise<PublicRedeemableCouponsDto> {
    return {
      redeemableCoupons: await this.findRedeemableCoupons(null),
      redeemedCouponValidDays: EARNED_COUPON_VALID_DAYS,
    };
  }

  async getAllMine(
    userId: string,
    query: PointsPaginationQueryDto = {},
  ): Promise<MyPointsDto> {
    const { limit = 10, offset = 0 } = query;

    const [
      transactions,
      [{ balance, transactionsTotal }],
      expiringLots,
      redeemableCoupons,
    ] = await Promise.all([
      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          couponCode: coupon.code,
          orderNumber: order.orderNumber,
          organizationName: organization.name,
          transaction: pointTransaction,
        })
        .from(pointTransaction)
        .leftJoin(
          organization,
          eq(pointTransaction.organizationId, organization.id),
        )
        .leftJoin(order, eq(pointTransaction.orderId, order.id))
        .leftJoin(userCoupon, eq(pointTransaction.userCouponId, userCoupon.id))
        .leftJoin(coupon, eq(userCoupon.couponId, coupon.id))
        .where(eq(pointTransaction.userId, userId))
        .orderBy(desc(pointTransaction.createdAt), desc(pointTransaction.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({
          balance: this.balance(),
          transactionsTotal: count(),
        })
        .from(pointTransaction)
        .where(eq(pointTransaction.userId, userId)),
      this.expiringLots([userId]),
      this.findRedeemableCoupons(userId),
    ]);

    return {
      balance,
      expiringSoon: expiringByPlatformDay(expiringLots, balance),
      redeemableCoupons,
      redeemedCouponValidDays: EARNED_COUPON_VALID_DAYS,
      transactions: transactions.map(
        ({
          confirmationNumber,
          couponCode,
          orderNumber,
          organizationName,
          transaction,
        }) => ({
          id: transaction.id,
          confirmationNumber,
          couponCode,
          createdAt: transaction.createdAt,
          expiresAt: transaction.expiresAt,
          isReward:
            transaction.type === 'adjust' && transaction.adjustedBy === null,
          orderNumber,
          organizationName,
          points: transaction.points,
          type: transaction.type,
        }),
      ),
      transactionsTotal,
    };
  }

  async notifyExpiringPoints(): Promise<number> {
    const organizations = await this.db
      .select({ id: organization.id })
      .from(organization);
    for (const { id } of organizations)
      await this.syncEarned({ organizationId: id }).catch((error: unknown) =>
        this.logger.error(error),
      );

    const today = platformMidnight(Date.now());
    const due = await this.db
      .select({
        expiresAt: sql<Date>`${pointTransaction.expiresAt}`.mapWith(
          pointTransaction.expiresAt,
        ),
        userId: pointTransaction.userId,
      })
      .from(pointTransaction)
      .where(
        and(
          gt(pointTransaction.remainingPoints, 0),
          isNull(pointTransaction.expiryRemindedAt),
          gte(
            pointTransaction.expiresAt,
            new Date(today + EXPIRY_REMINDER_FIRST_DAY * DAY_MS),
          ),
          lt(
            pointTransaction.expiresAt,
            new Date(today + (EXPIRING_SOON_DAYS + 1) * DAY_MS),
          ),
        ),
      );
    if (!due.length) return 0;

    const dueDays = new Set(
      due.map(
        ({ expiresAt, userId }) =>
          `${userId}:${platformDayNumber(expiresAt.getTime())}`,
      ),
    );
    const userIds = [...new Set(due.map(({ userId }) => userId))];
    const [lots, balances] = await Promise.all([
      this.expiringLots(userIds),
      this.db
        .select({ userId: pointTransaction.userId, balance: this.balance() })
        .from(pointTransaction)
        .where(inArray(pointTransaction.userId, userIds))
        .groupBy(pointTransaction.userId),
    ]);

    let notified = 0;
    for (const { userId, balance } of balances) {
      const userLots = lots.filter((lot) => lot.userId === userId);
      for (const { expiresAt, points } of expiringByPlatformDay(
        userLots,
        balance,
      )) {
        const day = platformDayNumber(expiresAt.getTime());
        if (!dueDays.has(`${userId}:${day}`)) continue;

        const lotIds = userLots
          .filter((lot) => platformDayNumber(lot.expiresAt.getTime()) === day)
          .map(({ id }) => id);
        try {
          await this.db.transaction(async (tx) => {
            const marked = await tx
              .update(pointTransaction)
              .set({ expiryRemindedAt: new Date() })
              .where(
                and(
                  inArray(pointTransaction.id, lotIds),
                  isNull(pointTransaction.expiryRemindedAt),
                ),
              )
              .returning({ id: pointTransaction.id });
            if (!marked.length) return;
            const sent = await this.mails.sendPointsExpiryReminder({
              userId,
              expiresAt,
              points,
            });
            if (sent) notified += 1;
          });
        } catch (error) {
          this.logger.error(error);
        }
      }
    }
    return notified;
  }

  async redeem(
    userId: string,
    couponId: string,
    confirmedPointsCost?: number,
  ): Promise<UserCouponResponseDto> {
    const found = await this.db.query.coupon.findFirst({
      where: and(
        eq(coupon.id, couponId),
        eq(coupon.isActive, true),
        isNotNull(coupon.pointsCost),
        usableAtOpenStore(),
        withinValidity(),
      ),
    });
    if (!found?.pointsCost) throw badRequestError('notRedeemable');

    const { voucher, locked } = await this.db.transaction(async (tx) => {
      const earns = await tx
        .select({
          id: pointTransaction.id,
          orderId: pointTransaction.orderId,
          organizationId: pointTransaction.organizationId,
          remainingPoints: pointTransaction.remainingPoints,
        })
        .from(pointTransaction)
        .where(
          and(
            eq(pointTransaction.userId, userId),
            inArray(pointTransaction.type, ['earn', 'revoke', 'adjust']),
            this.notExpired(),
          ),
        )
        .orderBy(...LOT_CONSUMPTION_ORDER)
        .for('update');

      const [locked] = await tx
        .select()
        .from(coupon)
        .where(
          and(
            eq(coupon.id, found.id),
            eq(coupon.isActive, true),
            isNotNull(coupon.pointsCost),
            usableAtOpenStore(),
            withinValidity(),
          ),
        )
        .for('update');
      if (!locked?.pointsCost) throw badRequestError('notRedeemable');
      const pointsCost = locked.pointsCost;
      if (
        confirmedPointsCost !== undefined &&
        confirmedPointsCost !== pointsCost
      )
        throw badRequestError('pointsCostChanged', { pointsCost });

      if (locked.totalLimit !== null) {
        const [{ value: reserved }] = await tx
          .select({ value: count() })
          .from(userCoupon)
          .where(
            and(
              eq(userCoupon.couponId, found.id),
              isNull(userCoupon.usedAt),
              walletCouponUnexpired(),
            ),
          );
        if (locked.usedCount + reserved >= locked.totalLimit)
          throw couponBadRequestError('usedUp');
      }

      // 每人上限要在鎖住點數列之後才數，這把鎖同時讓同一會員的兌換排隊
      if (locked.perUserLimit !== null) {
        const [{ value: redeemed }] = await tx
          .select({ value: count() })
          .from(userCoupon)
          .where(
            and(
              eq(userCoupon.couponId, found.id),
              eq(userCoupon.userId, userId),
              eq(userCoupon.source, 'redeemed'),
            ),
          );
        if (redeemed >= locked.perUserLimit)
          throw badRequestError('perUserLimitReached');
      }

      const balance = earns.reduce((sum, e) => sum + e.remainingPoints, 0);
      if (balance < pointsCost) throw badRequestError('insufficient');

      // 還能自行取消的預約單給的點數先不能換券，否則換券用掉再取消就白拿
      const heldOrderIds = new Set(
        (await findSelfCancellableOrders(tx, userId)).map(({ id }) => id),
      );
      const isHeld = ({ orderId, remainingPoints }: (typeof earns)[number]) =>
        remainingPoints > 0 && !!orderId && heldOrderIds.has(orderId);
      const heldPoints = earns
        .filter(isHeld)
        .reduce((sum, e) => sum + e.remainingPoints, 0);
      if (balance - heldPoints < pointsCost)
        throw badRequestError('heldByOrder');

      const redeemId = randomUUID();
      const allocations: LotAllocation[] = [];
      let deficit = pointsCost;
      for (const earn of earns) {
        if (deficit === 0) break;
        if (earn.remainingPoints <= 0 || isHeld(earn)) continue;
        const consumed = Math.min(earn.remainingPoints, deficit);
        await tx
          .update(pointTransaction)
          .set({
            remainingPoints: earn.remainingPoints - consumed,
            updatedAt: new Date(),
          })
          .where(eq(pointTransaction.id, earn.id));
        allocations.push({
          consumerTransactionId: redeemId,
          kind: 'redeem',
          points: consumed,
          sourceOrganizationId: earn.organizationId,
          sourceTransactionId: earn.id,
          userId,
        });
        deficit -= consumed;
      }

      const now = new Date();
      const [voucher] = await tx
        .insert(userCoupon)
        .values({
          id: randomUUID(),
          couponId: found.id,
          createdAt: now,
          expiresAt: earnedCouponExpiresAt(now),
          source: 'redeemed',
          userId,
        })
        .returning();

      await tx.insert(pointTransaction).values({
        id: redeemId,
        points: -pointsCost,
        type: 'redeem',
        userCouponId: voucher.id,
        userId,
      });
      await this.recordAllocations(tx, allocations);

      return { voucher, locked };
    });
    const toCustomerCoupon = await customerCouponMapper(this.db, [locked]);

    return {
      id: voucher.id,
      coupon: toCustomerCoupon(locked),
      source: voucher.source,
      usedAt: voucher.usedAt,
      expiresAt: voucher.expiresAt,
      createdAt: voucher.createdAt,
    };
  }
}
