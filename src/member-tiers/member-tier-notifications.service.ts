import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  sql,
} from 'drizzle-orm';

import { DAY_MS } from '../common/constants/timezone.js';
import { notBanned } from '../common/utils/users.js';
import {
  memberTierHistory,
  memberTierStatus,
  type MemberTierStatus,
} from '../db/schema/member-tiers.js';
import { order } from '../db/schema/orders.js';
import { user, type User } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  ORDER_PAID_EVENT,
  type OrderPaidEvent,
} from '../events/order-paid.event.js';
import { MailsService } from '../mails/mails.service.js';
import { toExpiresAt } from '../points/point-expiry.js';

import { findIssuedMemberTierGifts } from './member-tier-gifts.js';
import { MemberTiersService } from './member-tiers.service.js';
import { retentionReminderCutoff, tierRank } from './member-tiers.js';

const CHANGE_NOTICE_WINDOW_MS = DAY_MS;

@Injectable()
export class MemberTierNotificationsService {
  private readonly logger = new Logger(MemberTierNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly memberTiers: MemberTiersService,
  ) {}

  @OnEvent(ORDER_PAID_EVENT, { async: true })
  async onOrderPaid({ orderId }: OrderPaidEvent): Promise<void> {
    try {
      const [paid] = await this.db
        .select({ userId: order.userId })
        .from(order)
        .where(eq(order.id, orderId));
      if (paid?.userId) await this.notifyPending(paid.userId);
    } catch (error) {
      this.logger.error(`訂單 ${orderId} 的會員等級變更通知失敗`, error);
    }
  }

  async notifyPending(userId?: string): Promise<number> {
    const now = new Date();
    const members = await this.db
      .selectDistinct({ id: user.id, email: user.email, lang: user.lang })
      .from(memberTierHistory)
      .innerJoin(user, eq(user.id, memberTierHistory.userId))
      .where(
        and(
          this.pendingChange(now),
          eq(user.emailVerified, true),
          notBanned(now),
          userId === undefined ? undefined : eq(user.id, userId),
        ),
      );

    let notified = 0;
    for (const member of members)
      try {
        if (await this.notifyChange(member, now)) notified++;
      } catch (error) {
        this.logger.error(error);
      }

    return notified;
  }

  async remindRetention(): Promise<number> {
    const now = new Date();
    const due = await this.db
      .select()
      .from(memberTierStatus)
      .where(
        and(
          isNull(memberTierStatus.retentionRemindedAt),
          gt(memberTierStatus.expiresAt, now),
          lt(memberTierStatus.expiresAt, retentionReminderCutoff(now)),
        ),
      );

    let notified = 0;
    for (const status of due)
      try {
        if (await this.remind(status)) notified++;
      } catch (error) {
        this.logger.error(error);
      }

    return notified;
  }

  private pendingChange(now: Date) {
    return and(
      isNull(memberTierHistory.notifiedAt),
      gt(
        memberTierHistory.createdAt,
        new Date(now.getTime() - CHANGE_NOTICE_WINDOW_MS),
      ),
    );
  }

  // 先 commit 認領再寄信：在 transaction 內等 SMTP 會占住連線
  private async notifyChange(
    member: Pick<User, 'email' | 'id' | 'lang'>,
    now: Date,
  ): Promise<boolean> {
    const notifiedAt = new Date();
    const claimed = await this.db
      .update(memberTierHistory)
      .set({ notifiedAt })
      .where(
        and(eq(memberTierHistory.userId, member.id), this.pendingChange(now)),
      )
      .returning();
    if (!claimed.length) return false;

    const [latestNotified] = await this.db
      .select({ createdAt: memberTierHistory.createdAt })
      .from(memberTierHistory)
      .where(
        and(
          eq(memberTierHistory.userId, member.id),
          isNotNull(memberTierHistory.notifiedAt),
          notInArray(
            memberTierHistory.id,
            claimed.map(({ id }) => id),
          ),
        ),
      )
      .orderBy(desc(memberTierHistory.createdAt))
      .limit(1);
    const changes = claimed
      .filter(
        ({ createdAt }) =>
          !latestNotified || createdAt >= latestNotified.createdAt,
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const last = changes.at(-1);
    if (!last) return false;

    const { fromTier } = changes[0];
    const { createdAt, toTier } = last;
    const retained = last.reason === 'retained';
    if (fromTier === toTier && !retained) return false;

    const downgrade = changes.findLast(
      ({ reason }) => reason === 'expired' || reason === 'refund',
    );
    const kind = retained
      ? 'retained'
      : tierRank(toTier) > tierRank(fromTier) || !downgrade
        ? 'upgraded'
        : downgrade.reason === 'refund'
          ? 'refund'
          : 'expired';
    try {
      const gifts = await findIssuedMemberTierGifts(
        this.db,
        member.id,
        changes.map((change) => change.createdAt),
      );
      if (retained && !gifts) return false;

      await this.mails.sendMemberTierChanged(member, {
        expiresAt: toExpiresAt(createdAt),
        fromTier,
        gifts,
        kind,
        returnOffer:
          kind === 'expired'
            ? await this.memberTiers.findReturnOffer(member.id, fromTier)
            : null,
        toTier,
      });
    } catch (error) {
      this.logger.error(error);
      await this.db
        .update(memberTierHistory)
        .set({ notifiedAt: null })
        .where(
          and(
            inArray(
              memberTierHistory.id,
              changes.map(({ id }) => id),
            ),
            eq(memberTierHistory.notifiedAt, notifiedAt),
          ),
        );
      return false;
    }

    return true;
  }

  // 先 commit 認領再寄信：在 transaction 內等 SMTP，要更新狀態列的付款會一起等
  private async remind(status: MemberTierStatus): Promise<boolean> {
    const { expiresAt, tier, userId } = status;
    const points = await this.memberTiers.pointsToRetain(status);
    if (!points) return false;

    const retentionRemindedAt = new Date();
    const claimed = await this.db
      .update(memberTierStatus)
      .set({
        retentionRemindedAt,
        updatedAt: sql`${memberTierStatus.updatedAt}`,
      })
      .where(
        and(
          eq(memberTierStatus.userId, userId),
          eq(memberTierStatus.tier, tier),
          eq(memberTierStatus.expiresAt, expiresAt),
          isNull(memberTierStatus.retentionRemindedAt),
        ),
      )
      .returning({ userId: memberTierStatus.userId });
    if (!claimed.length) return false;

    const sent = await this.mails
      .sendMemberTierRetentionReminder({ expiresAt, points, tier, userId })
      .catch((error: unknown) => {
        this.logger.error(error);
        return false;
      });
    if (!sent)
      await this.db
        .update(memberTierStatus)
        .set({
          retentionRemindedAt: null,
          updatedAt: sql`${memberTierStatus.updatedAt}`,
        })
        .where(
          and(
            eq(memberTierStatus.userId, userId),
            eq(memberTierStatus.retentionRemindedAt, retentionRemindedAt),
          ),
        );

    return sent;
  }
}
