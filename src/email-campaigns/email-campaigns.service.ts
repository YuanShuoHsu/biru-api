import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm';

import { acceptsMarketing } from '../common/utils/users.js';
import {
  emailCampaign,
  emailCampaignDelivery,
  type EmailCampaign,
} from '../db/schema/email-campaigns.js';
import {
  DEFAULT_LANGUAGE,
  languagesEnum,
  type Language,
} from '../db/schema/enums.js';
import { user, type User } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import { emailCampaignDailyLimit } from './daily-limit.js';
import type {
  EmailCampaignAudienceDto,
  EmailCampaignListResponseDto,
  EmailCampaignResponseDto,
  SaveEmailCampaignDto,
} from './dto/email-campaign.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './email-campaign-errors.js';

const assertContent = ({
  actionLabel,
  actionPath,
  body,
  subject,
}: SaveEmailCampaignDto): void => {
  if ((actionLabel === null) !== (actionPath === null))
    throw badRequestError('actionIncomplete');

  const fields = [subject, body, ...(actionLabel ? [actionLabel] : [])];
  for (const language of languagesEnum.enumValues) {
    const filled = fields.filter((field) => field[language]?.trim()).length;
    if (
      filled !== fields.length &&
      (filled > 0 || language === DEFAULT_LANGUAGE)
    )
      throw badRequestError('contentIncomplete');
  }
};

@Injectable()
export class EmailCampaignsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly configService: ConfigService,
    private readonly mailsService: MailsService,
  ) {}

  private async find(where?: SQL): Promise<EmailCampaignResponseDto[]> {
    const rows = await this.db
      .select({
        campaign: emailCampaign,
        createdByEmail: user.email,
        createdByName: user.name,
      })
      .from(emailCampaign)
      .leftJoin(user, eq(user.id, emailCampaign.createdBy))
      .where(where)
      .orderBy(desc(emailCampaign.createdAt), desc(emailCampaign.id));
    const deliveries = await this.db
      .select({
        count: count(),
        emailCampaignId: emailCampaignDelivery.emailCampaignId,
        status: emailCampaignDelivery.status,
      })
      .from(emailCampaignDelivery)
      .where(
        inArray(
          emailCampaignDelivery.emailCampaignId,
          rows.map(({ campaign }) => campaign.id),
        ),
      )
      .groupBy(
        emailCampaignDelivery.emailCampaignId,
        emailCampaignDelivery.status,
      );

    return rows.map(
      ({
        campaign: { createdBy: _createdBy, ...campaign },
        createdByEmail,
        createdByName,
      }) => {
        const own = deliveries.filter(
          ({ emailCampaignId }) => emailCampaignId === campaign.id,
        );
        const countOf = (status: (typeof own)[number]['status']) =>
          own.find((row) => row.status === status)?.count ?? 0;

        return {
          ...campaign,
          createdByEmail,
          createdByName,
          deliveries: {
            failed: countOf('failed'),
            sent: countOf('sent'),
            skipped: countOf('skipped'),
            total: own.reduce((total, row) => total + row.count, 0),
          },
        };
      },
    );
  }

  async findAll(): Promise<EmailCampaignListResponseDto> {
    const data = await this.find();

    return { data, total: data.length };
  }

  async findOne(id: string): Promise<EmailCampaignResponseDto> {
    const [found] = await this.find(eq(emailCampaign.id, id));
    if (!found) throw notFoundError('notFound');

    return found;
  }

  async audience(): Promise<EmailCampaignAudienceDto> {
    const [{ recipients }] = await this.db
      .select({ recipients: count() })
      .from(user)
      .where(acceptsMarketing(new Date()));
    const dailyLimit = emailCampaignDailyLimit(this.configService);

    return {
      dailyLimit,
      estimatedDays: dailyLimit ? Math.ceil(recipients / dailyLimit) : null,
      recipients,
    };
  }

  async create(
    dto: SaveEmailCampaignDto,
    createdBy: string,
  ): Promise<EmailCampaignResponseDto> {
    assertContent(dto);
    const id = randomUUID();
    await this.db.insert(emailCampaign).values({ ...dto, createdBy, id });

    return this.findOne(id);
  }

  private async changeStatus(
    id: string,
    from: EmailCampaign['status'],
    values: Partial<EmailCampaign>,
  ): Promise<boolean> {
    const changed = await this.db
      .update(emailCampaign)
      .set(values)
      .where(and(eq(emailCampaign.id, id), eq(emailCampaign.status, from)))
      .returning({ id: emailCampaign.id });

    return changed.length > 0;
  }

  async update(
    id: string,
    dto: SaveEmailCampaignDto,
  ): Promise<EmailCampaignResponseDto> {
    assertContent(dto);
    await this.findOne(id);
    if (!(await this.changeStatus(id, 'draft', dto)))
      throw conflictError('notDraft');

    return this.findOne(id);
  }

  async remove(id: string): Promise<void> {
    await this.findOne(id);
    const deleted = await this.db
      .delete(emailCampaign)
      .where(and(eq(emailCampaign.id, id), eq(emailCampaign.status, 'draft')))
      .returning({ id: emailCampaign.id });
    if (!deleted.length) throw conflictError('notDraft');
  }

  async sendTest(
    id: string,
    recipient: Pick<User, 'email' | 'id'>,
    lang: Language,
  ): Promise<void> {
    await this.mailsService.sendEmailCampaignTest(
      recipient,
      await this.findOne(id),
      lang,
    );
  }

  async send(
    id: string,
    scheduledAt?: string,
  ): Promise<EmailCampaignResponseDto> {
    const now = new Date();
    const startsAt = scheduledAt ? new Date(scheduledAt) : now;
    if (startsAt < now) throw badRequestError('scheduledInPast');

    await this.findOne(id);
    if (
      !(await this.changeStatus(id, 'draft', {
        scheduledAt: startsAt,
        status: 'scheduled',
      }))
    )
      throw conflictError('notDraft');

    return this.findOne(id);
  }

  /** 還沒開始寄的退回草稿；寄到一半的停在目前進度 */
  async cancel(id: string): Promise<EmailCampaignResponseDto> {
    await this.findOne(id);
    const cancelled =
      (await this.changeStatus(id, 'scheduled', {
        scheduledAt: null,
        status: 'draft',
      })) ||
      (await this.changeStatus(id, 'sending', {
        endedAt: new Date(),
        status: 'cancelled',
      }));
    if (!cancelled) throw conflictError('notCancellable');

    return this.findOne(id);
  }
}
