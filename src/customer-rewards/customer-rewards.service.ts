import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import { DAY_MS } from '../common/constants/timezone.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { notBanned } from '../common/utils/users.js';
import { issueRewardCoupon } from '../coupons/coupon-grants.js';
import { revokeRewardCoupons } from '../coupons/reward-coupons.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import { customerRewardGrant } from '../db/schema/customer-rewards.js';
import { customerMilestone } from '../db/schema/customer-serials.js';
import {
  leaderboardSettlement,
  leaderboardSnapshot,
} from '../db/schema/leaderboards.js';
import { organization } from '../db/schema/organizations.js';
import { referralReward } from '../db/schema/referrals.js';
import { user, type User } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  CUSTOMER_MILESTONE_EVENT,
  type CustomerMilestoneEvent,
} from '../events/customer-milestone.event.js';
import { REFERRAL_REWARD_EVENT } from '../events/referral-reward.event.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { MailsService } from '../mails/mails.service.js';
import { PointsService } from '../points/points.service.js';
import { NotificationsService } from '../push/notifications.service.js';

import {
  customerRewardLines,
  customerRewardPath,
  type CustomerRewardNotice,
} from './customer-reward-text.js';

const NOTICE_WINDOW_MS = 7 * DAY_MS;
const PUSH_TTL_SECONDS = 60 * 60;
const REFERRAL_REWARD_NOTE = '推薦好友獎勵';

type NoticeKind = 'issued' | 'revoked';
type Recipient = Pick<User, 'email' | 'id' | 'lang'>;

const NOTIFIED_COLUMN = {
  issued: 'notifiedAt',
  revoked: 'revocationNotifiedAt',
} as const satisfies Record<NoticeKind, keyof typeof customerRewardGrant>;

@Injectable()
export class CustomerRewardsService {
  private readonly logger = new Logger(CustomerRewardsService.name);
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
    private readonly points: PointsService,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  @OnEvent(CUSTOMER_MILESTONE_EVENT, { async: true })
  async onCustomerMilestone({ notices }: CustomerMilestoneEvent) {
    if (notices.every(({ kind }) => kind === 'approaching')) return;
    try {
      await this.processPending();
    } catch (error) {
      this.logger.error('處理里程碑獎勵失敗', error);
    }
  }

  @OnEvent(REFERRAL_REWARD_EVENT, { async: true })
  async onReferralReward() {
    try {
      await this.processPending();
    } catch (error) {
      this.logger.error('處理推薦獎勵失敗', error);
    }
  }

  async processPending(): Promise<void> {
    await this.withdrawRevoked();
    await this.issuePending();
    await this.notifyPending('issued');
    await this.notifyPending('revoked');
  }

  // 券停用、過期或發完時先留著，修好後下次再發
  async issuePending(): Promise<number> {
    const pending = await this.db
      .select({
        id: customerRewardGrant.id,
        milestoneSerial: customerMilestone.serial,
        organizationId: organization.id,
        period: leaderboardSettlement.period,
        referralRewardId: customerRewardGrant.referralRewardId,
      })
      .from(customerRewardGrant)
      .leftJoin(
        customerMilestone,
        eq(customerMilestone.id, customerRewardGrant.milestoneId),
      )
      .leftJoin(
        leaderboardSettlement,
        eq(leaderboardSettlement.id, customerRewardGrant.settlementId),
      )
      .leftJoin(
        referralReward,
        eq(referralReward.id, customerRewardGrant.referralRewardId),
      )
      .leftJoin(organization, this.isRewardScope())
      .where(
        and(
          isNull(customerRewardGrant.issuedAt),
          isNull(customerRewardGrant.revokedAt),
          isNull(customerMilestone.revokedAt),
          isNull(referralReward.revokedAt),
        ),
      )
      .orderBy(asc(customerRewardGrant.createdAt), asc(customerRewardGrant.id));

    let issued = 0;
    for (const { id, organizationId, ...source } of pending)
      try {
        const note = source.referralRewardId
          ? REFERRAL_REWARD_NOTE
          : source.milestoneSerial === null
            ? `${source.period} 月榜獎勵`
            : `第 ${source.milestoneSerial} 位顧客獎勵`;
        if (await this.issue(id, organizationId, note)) issued++;
        else this.logger.warn(`獎勵 ${id} 的優惠券目前不能發，之後再試`);
      } catch (error) {
        this.logger.error(`發放獎勵 ${id} 失敗`, error);
      }

    return issued;
  }

  private issue(
    grantId: string,
    organizationId: string | null,
    note: string,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [grant] = await tx
        .select()
        .from(customerRewardGrant)
        .where(
          and(
            eq(customerRewardGrant.id, grantId),
            isNull(customerRewardGrant.issuedAt),
            isNull(customerRewardGrant.revokedAt),
          ),
        )
        .for('update', { skipLocked: true });
      if (!grant) return true;

      const { couponId, points, referralRewardId, userId } = grant;
      const pointTransactionId = points
        ? await this.points.issueReward(tx, {
            note,
            organizationId,
            points,
            userId,
          })
        : null;
      const userCouponId = couponId
        ? await issueRewardCoupon(
            tx,
            couponId,
            userId,
            referralRewardId ? 'referral' : 'customerReward',
          )
        : null;
      if (!pointTransactionId && !userCouponId) return false;

      await tx
        .update(customerRewardGrant)
        .set({ issuedAt: new Date(), pointTransactionId, userCouponId })
        .where(eq(customerRewardGrant.id, grantId));

      return true;
    });
  }

  private async withdrawRevoked(): Promise<void> {
    const revoked = await this.db
      .select({
        id: customerRewardGrant.id,
        serial: customerMilestone.serial,
      })
      .from(customerRewardGrant)
      .leftJoin(
        customerMilestone,
        eq(customerMilestone.id, customerRewardGrant.milestoneId),
      )
      .leftJoin(
        referralReward,
        eq(referralReward.id, customerRewardGrant.referralRewardId),
      )
      .where(
        and(
          or(
            isNotNull(customerMilestone.revokedAt),
            isNotNull(referralReward.revokedAt),
          ),
          isNull(customerRewardGrant.revokedAt),
        ),
      );

    for (const { id, serial } of revoked)
      try {
        await this.db.transaction(async (tx) => {
          const [grant] = await tx
            .select()
            .from(customerRewardGrant)
            .where(
              and(
                eq(customerRewardGrant.id, id),
                isNull(customerRewardGrant.revokedAt),
              ),
            )
            .for('update', { skipLocked: true });
          if (!grant) return;

          if (grant.pointTransactionId)
            await this.points.withdrawReward(
              tx,
              grant.pointTransactionId,
              serial === null
                ? `收回${REFERRAL_REWARD_NOTE}`
                : `收回第 ${serial} 位顧客獎勵`,
            );
          if (grant.userCouponId)
            await revokeRewardCoupons(
              tx,
              eq(userCoupon.id, grant.userCouponId),
            );
          await tx
            .update(customerRewardGrant)
            .set({ revokedAt: new Date() })
            .where(eq(customerRewardGrant.id, id));
        });
      } catch (error) {
        this.logger.error(`收回獎勵 ${id} 失敗`, error);
      }
  }

  private isRewardScope() {
    return or(
      eq(organization.id, customerMilestone.organizationId),
      eq(organization.id, leaderboardSettlement.organizationId),
    );
  }

  private pendingNotice(kind: NoticeKind) {
    const since = new Date(Date.now() - NOTICE_WINDOW_MS);
    return kind === 'issued'
      ? and(
          gt(customerRewardGrant.issuedAt, since),
          isNull(customerRewardGrant.revokedAt),
          isNull(customerRewardGrant.notifiedAt),
        )
      : and(
          gt(customerRewardGrant.revokedAt, since),
          isNotNull(customerRewardGrant.notifiedAt),
          isNull(customerRewardGrant.revocationNotifiedAt),
        );
  }

  // 帳戶通知，不看會員是否訂閱行銷信
  private async notifyPending(kind: NoticeKind): Promise<void> {
    const recipients = await this.db
      .selectDistinct({ id: user.id, email: user.email, lang: user.lang })
      .from(customerRewardGrant)
      .innerJoin(user, eq(user.id, customerRewardGrant.userId))
      .where(
        and(
          this.pendingNotice(kind),
          eq(user.emailVerified, true),
          notBanned(new Date()),
        ),
      );

    for (const recipient of recipients)
      try {
        await this.notifyRecipient(recipient, kind);
      } catch (error) {
        this.logger.error(error);
      }
  }

  // 先 commit 認領再寄信：在 transaction 內等 SMTP 會占住連線
  private async notifyRecipient(
    recipient: Recipient,
    kind: NoticeKind,
  ): Promise<void> {
    const column = NOTIFIED_COLUMN[kind];
    const claimed = await this.db
      .update(customerRewardGrant)
      .set({ [column]: new Date() })
      .where(
        and(
          eq(customerRewardGrant.userId, recipient.id),
          this.pendingNotice(kind),
        ),
      )
      .returning({ id: customerRewardGrant.id });
    if (!claimed.length) return;

    const ids = claimed.map(({ id }) => id);
    try {
      const { orderId, rewards } = await this.describe(ids);
      const email = () =>
        this.mails.sendCustomerReward(recipient, kind, rewards);
      if (kind === 'issued' && orderId)
        await this.notifications.notify(
          { orderId },
          {
            push: {
              title: 'push.customer_reward.title',
              body: 'push.customer_reward.body',
              args: {},
              localizedArgs: (lang) => ({
                rewards: customerRewardLines(this.i18n, rewards, lang).join(
                  '\n',
                ),
              }),
              path: customerRewardPath(rewards),
              tag: `customer-reward:${orderId}`,
              ttlSeconds: PUSH_TTL_SECONDS,
            },
            email,
          },
        );
      else await email();
    } catch (error) {
      await this.db
        .update(customerRewardGrant)
        .set({ [column]: null })
        .where(inArray(customerRewardGrant.id, ids));
      throw error;
    }
  }

  private async describe(
    grantIds: string[],
  ): Promise<{ orderId: string | null; rewards: CustomerRewardNotice[] }> {
    const rows = await this.db
      .select({
        board: leaderboardSettlement.board,
        couponCode: coupon.code,
        orderId: customerMilestone.orderId,
        organizationName: organization.name,
        period: leaderboardSettlement.period,
        points: customerRewardGrant.points,
        rank: leaderboardSnapshot.rank,
        referralRewardId: customerRewardGrant.referralRewardId,
        serial: customerMilestone.serial,
      })
      .from(customerRewardGrant)
      .leftJoin(coupon, eq(coupon.id, customerRewardGrant.couponId))
      .leftJoin(
        customerMilestone,
        eq(customerMilestone.id, customerRewardGrant.milestoneId),
      )
      .leftJoin(
        leaderboardSettlement,
        eq(leaderboardSettlement.id, customerRewardGrant.settlementId),
      )
      .leftJoin(
        leaderboardSnapshot,
        and(
          eq(leaderboardSnapshot.settlementId, leaderboardSettlement.id),
          eq(leaderboardSnapshot.userId, customerRewardGrant.userId),
        ),
      )
      .leftJoin(organization, this.isRewardScope())
      .where(inArray(customerRewardGrant.id, grantIds))
      .orderBy(asc(customerRewardGrant.createdAt), asc(customerRewardGrant.id));

    return {
      orderId: rows.find(({ orderId }) => orderId)?.orderId ?? null,
      rewards: rows.flatMap<CustomerRewardNotice>(
        ({ board, couponCode, organizationName, points, period, ...row }) => {
          const reward = { couponCode, organizationName, points };
          if (row.referralRewardId) return [{ ...reward, referral: true }];
          if (row.serial !== null) return [{ ...reward, serial: row.serial }];
          return board && board !== 'game' && period && row.rank !== null
            ? [{ ...reward, board, period, rank: row.rank }]
            : [];
        },
      ),
    };
  }
}
