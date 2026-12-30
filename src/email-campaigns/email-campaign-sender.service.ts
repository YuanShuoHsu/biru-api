import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  and,
  asc,
  count,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  not,
  or,
  sql,
} from 'drizzle-orm';

import { acceptsMarketing } from '../common/utils/users.js';
import {
  emailCampaign,
  emailCampaignDelivery,
  type EmailCampaign,
} from '../db/schema/email-campaigns.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import { emailCampaignDailyLimit } from './daily-limit.js';

const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 5;
const RETRY_AFTER_MS = 60 * 60 * 1000;
const STUCK_AFTER_MS = 10 * 60 * 1000;

type Claimed = Pick<
  typeof emailCampaignDelivery.$inferSelect,
  'attempts' | 'id' | 'userId'
>;

@Injectable()
export class EmailCampaignSenderService {
  private readonly logger = new Logger(EmailCampaignSenderService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly configService: ConfigService,
    private readonly mailsService: MailsService,
  ) {}

  async sendDue(): Promise<number> {
    await this.startDue();
    await this.failStuck();

    const campaigns = await this.db
      .select()
      .from(emailCampaign)
      .where(eq(emailCampaign.status, 'sending'))
      .orderBy(asc(emailCampaign.scheduledAt), asc(emailCampaign.id));

    let quota = Math.min(BATCH_SIZE, await this.remainingToday());
    let sent = 0;
    for (const campaign of campaigns) {
      while (quota > 0) {
        const claimed = await this.claim(campaign.id);
        if (!claimed) break;

        const result = await this.deliver(campaign, claimed);
        if (result !== 'skipped') quota--;
        if (result === 'sent') sent++;
        // 多半是寄信服務整個出問題或額度用完，下一分鐘再試
        if (result === 'error') return sent;
      }
      await this.completeIfDone(campaign.id);
    }

    return sent;
  }

  private async startDue(): Promise<void> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const started = await tx
        .update(emailCampaign)
        .set({ status: 'sending' })
        .where(
          and(
            eq(emailCampaign.status, 'scheduled'),
            lte(emailCampaign.scheduledAt, now),
          ),
        )
        .returning({ id: emailCampaign.id });

      for (const { id } of started)
        await tx.insert(emailCampaignDelivery).select(
          tx
            .select({
              id: sql<string>`gen_random_uuid()::text`.as('id'),
              emailCampaignId: sql<string>`${id}::text`.as('email_campaign_id'),
              userId: user.id,
              status: sql`'pending'::email_campaign_delivery_status`.as(
                'status',
              ),
              attempts: sql<number>`0`.as('attempts'),
              claimedAt: sql<Date | null>`null::timestamp`.as('claimed_at'),
            })
            .from(user)
            .where(acceptsMarketing(now)),
        );
    });
  }

  // 寄信途中行程中斷，不知道有沒有寄出：寧可漏寄，不重複寄
  private async failStuck(): Promise<void> {
    await this.db
      .update(emailCampaignDelivery)
      .set({ status: 'failed' })
      .where(
        and(
          eq(emailCampaignDelivery.status, 'sending'),
          lt(
            emailCampaignDelivery.claimedAt,
            new Date(Date.now() - STUCK_AFTER_MS),
          ),
        ),
      );
  }

  // Resend 的每日額度以 UTC 日計算
  // https://resend.com/docs/knowledge-base/resend-sending-limits
  private async remainingToday(): Promise<number> {
    const [{ used }] = await this.db
      .select({ used: count() })
      .from(emailCampaignDelivery)
      .where(
        and(
          gte(
            emailCampaignDelivery.claimedAt,
            new Date(new Date().setUTCHours(0, 0, 0, 0)),
          ),
          ne(emailCampaignDelivery.status, 'skipped'),
        ),
      );

    return emailCampaignDailyLimit(this.configService) - used;
  }

  // 先 commit 認領再寄信：在 transaction 內等 SMTP 會占住連線；取消後就不再認領
  private async claim(emailCampaignId: string): Promise<Claimed | undefined> {
    const now = new Date();
    const next = this.db
      .select({ id: emailCampaignDelivery.id })
      .from(emailCampaignDelivery)
      .innerJoin(
        emailCampaign,
        eq(emailCampaign.id, emailCampaignDelivery.emailCampaignId),
      )
      .where(
        and(
          eq(emailCampaignDelivery.emailCampaignId, emailCampaignId),
          eq(emailCampaign.status, 'sending'),
          eq(emailCampaignDelivery.status, 'pending'),
          or(
            isNull(emailCampaignDelivery.claimedAt),
            lt(
              emailCampaignDelivery.claimedAt,
              new Date(now.getTime() - RETRY_AFTER_MS),
            ),
          ),
        ),
      )
      .orderBy(
        sql`${emailCampaignDelivery.claimedAt} asc nulls first`,
        asc(emailCampaignDelivery.id),
      )
      .limit(1)
      .for('update', { of: emailCampaignDelivery, skipLocked: true });

    const [claimed] = await this.db
      .update(emailCampaignDelivery)
      .set({
        attempts: sql`${emailCampaignDelivery.attempts} + 1`,
        claimedAt: now,
        status: 'sending',
      })
      .where(inArray(emailCampaignDelivery.id, next))
      .returning({
        attempts: emailCampaignDelivery.attempts,
        id: emailCampaignDelivery.id,
        userId: emailCampaignDelivery.userId,
      });

    return claimed;
  }

  private async deliver(
    campaign: EmailCampaign,
    { attempts, id, userId }: Claimed,
  ): Promise<'error' | 'sent' | 'skipped'> {
    let result: 'error' | 'sent' | 'skipped';
    try {
      result =
        userId && (await this.mailsService.sendEmailCampaign(userId, campaign))
          ? 'sent'
          : 'skipped';
    } catch (error) {
      this.logger.error(error);
      result = 'error';
    }

    await this.db
      .update(emailCampaignDelivery)
      .set({
        status:
          result !== 'error'
            ? result
            : attempts < MAX_ATTEMPTS
              ? 'pending'
              : 'failed',
      })
      .where(eq(emailCampaignDelivery.id, id));

    return result;
  }

  private async completeIfDone(id: string): Promise<void> {
    await this.db
      .update(emailCampaign)
      .set({ endedAt: new Date(), status: 'completed' })
      .where(
        and(
          eq(emailCampaign.id, id),
          eq(emailCampaign.status, 'sending'),
          not(
            exists(
              this.db
                .select({ id: emailCampaignDelivery.id })
                .from(emailCampaignDelivery)
                .where(
                  and(
                    eq(emailCampaignDelivery.emailCampaignId, id),
                    inArray(emailCampaignDelivery.status, [
                      'pending',
                      'sending',
                    ]),
                  ),
                ),
            ),
          ),
        ),
      );
  }
}
