import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { and, asc, eq, gt, isNull, ne, sql, type SQL } from 'drizzle-orm';

import { notBanned } from '../common/utils/users.js';
import { user, type ModerationStatus } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

// https://cloud.google.com/natural-language/docs/reference/rest/v2/documents/moderateText
const MODERATE_TEXT_URL =
  'https://language.googleapis.com/v2/documents:moderateText';

const REJECTED_CATEGORIES = ['Profanity', 'Insult', 'Sexual', 'Derogatory'];

// https://cloud.google.com/natural-language/docs/moderating-text
export const NAME_MODERATION_THRESHOLD = 0.5;

const TIMEOUT_MS = 3000;

export const NAME_MODERATION_BATCH_SIZE = 100;

type ModerationResult =
  Exclude<ModerationStatus, 'pending'> | 'unprocessable' | 'unavailable';

type ModerationCategory = { name: string; confidence: number };

const isCategory = (value: unknown): value is ModerationCategory =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ModerationCategory).name === 'string' &&
  typeof (value as ModerationCategory).confidence === 'number';

const MODERATED_FIELDS = {
  name: {
    value: user.name,
    status: user.nameModerationStatus,
    set: (nameModerationStatus: ModerationStatus) => ({
      nameModerationStatus,
      nameRejectionNotifiedAt: null,
    }),
    filled: sql`btrim(${user.name}) <> ''`,
  },
  nickname: {
    value: user.leaderboardNickname,
    status: user.leaderboardNicknameModerationStatus,
    set: (leaderboardNicknameModerationStatus: ModerationStatus) => ({
      leaderboardNicknameModerationStatus,
    }),
    filled: ne(user.leaderboardNickname, ''),
  },
} as const;

// https://cloud.google.com/apis/design/errors#error_info
const isInvalidApiKey = (body: unknown) =>
  JSON.stringify(body ?? null).includes('"API_KEY_INVALID"');

type ModeratedField = keyof typeof MODERATED_FIELDS;

@Injectable()
export class NameModerationService {
  private readonly logger = new Logger(NameModerationService.name);
  private readonly apiKey: string | undefined;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    configService: ConfigService,
    private readonly mailsService: MailsService,
  ) {
    this.apiKey =
      configService.get<string>('GOOGLE_CLOUD_API_KEY') || undefined;
  }

  get enabled() {
    return this.apiKey !== undefined;
  }

  async moderate(content: string): Promise<ModerationStatus> {
    const result = await this.requestModeration(content);
    return result === 'passed' || result === 'rejected' ? result : 'pending';
  }

  private async requestModeration(content: string): Promise<ModerationResult> {
    if (!this.apiKey) return 'unavailable';

    try {
      const res = await fetch(MODERATE_TEXT_URL, {
        method: 'POST',
        // https://cloud.google.com/apis/docs/system-parameters
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.apiKey,
        },
        body: JSON.stringify({ document: { type: 'PLAIN_TEXT', content } }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`名稱審核失敗：HTTP ${res.status}`);
        return res.status === 400 && !isInvalidApiKey(await res.json())
          ? 'unprocessable'
          : 'unavailable';
      }

      const { moderationCategories } = (await res.json()) as {
        moderationCategories?: unknown;
      };
      if (
        !Array.isArray(moderationCategories) ||
        !moderationCategories.every(isCategory)
      ) {
        this.logger.warn('名稱審核失敗：回應格式不符');
        return 'unavailable';
      }

      const confidences = REJECTED_CATEGORIES.map(
        (name) =>
          moderationCategories.find((category) => category.name === name)
            ?.confidence,
      );
      if (confidences.some((confidence) => confidence === undefined)) {
        this.logger.warn('名稱審核失敗：回應缺少審核類別');
        return 'unavailable';
      }

      return confidences.some(
        (confidence) => confidence! > NAME_MODERATION_THRESHOLD,
      )
        ? 'rejected'
        : 'passed';
    } catch (error) {
      this.logger.warn('名稱審核失敗', error);
      return 'unavailable';
    }
  }

  async moderateField(userId: string, field: ModeratedField, value: string) {
    const status = await this.moderate(value);
    if (status !== 'pending')
      await this.saveStatus(userId, field, value, status);
    return status;
  }

  private async saveStatus(
    userId: string,
    field: ModeratedField,
    value: string,
    status: ModerationStatus,
  ) {
    const {
      value: column,
      status: statusColumn,
      set,
    } = MODERATED_FIELDS[field];
    await this.db
      .update(user)
      .set(set(status))
      .where(
        and(eq(user.id, userId), eq(column, value), ne(statusColumn, status)),
      );
  }

  async moderatePending() {
    let moderated = 0;
    for (const field of Object.keys(MODERATED_FIELDS) as ModeratedField[]) {
      const { value, status, filled } = MODERATED_FIELDS[field];
      let after: string | undefined;

      for (;;) {
        const conditions: SQL[] = [eq(status, 'pending'), filled];
        if (after !== undefined) conditions.push(gt(user.id, after));
        const rows = await this.db
          .select({ id: user.id, value })
          .from(user)
          .where(and(...conditions))
          .orderBy(asc(user.id))
          .limit(NAME_MODERATION_BATCH_SIZE);

        for (const row of rows) {
          const result = await this.requestModeration(row.value!);
          if (result === 'unavailable') return moderated;
          if (result === 'unprocessable') {
            this.logger.warn(`略過無法審核的 ${field}：會員 ${row.id}`);
            continue;
          }
          await this.saveStatus(row.id, field, row.value!, result);
          moderated++;
        }

        if (rows.length < NAME_MODERATION_BATCH_SIZE) break;
        after = rows.at(-1)!.id;
      }
    }
    return moderated;
  }

  async notifyRejectedNames() {
    let notified = 0;
    let after: string | undefined;

    for (;;) {
      const conditions: SQL[] = [
        eq(user.nameModerationStatus, 'rejected'),
        isNull(user.nameRejectionNotifiedAt),
        eq(user.emailVerified, true),
        notBanned(new Date())!,
      ];
      if (after !== undefined) conditions.push(gt(user.id, after));
      const rows = await this.db
        .select({ id: user.id, email: user.email, lang: user.lang })
        .from(user)
        .where(and(...conditions))
        .orderBy(asc(user.id))
        .limit(NAME_MODERATION_BATCH_SIZE);

      for (const row of rows) {
        try {
          await this.db.transaction(async (tx) => {
            const marked = await tx
              .update(user)
              .set({ nameRejectionNotifiedAt: new Date() })
              .where(
                and(
                  eq(user.id, row.id),
                  eq(user.nameModerationStatus, 'rejected'),
                  isNull(user.nameRejectionNotifiedAt),
                ),
              )
              .returning({ id: user.id });
            if (!marked.length) return;
            await this.mailsService.sendNameRejected(row);
            notified++;
          });
        } catch (error) {
          this.logger.error(error);
        }
      }

      if (rows.length < NAME_MODERATION_BATCH_SIZE) return notified;
      after = rows.at(-1)!.id;
    }
  }
}
