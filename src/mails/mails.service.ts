import { MailerService, type ISendMailOptions } from '@nestjs-modules/mailer';
import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { and, eq } from 'drizzle-orm';
import { I18nContext, I18nService } from 'nestjs-i18n';
import type { NodemailerError } from 'nodemailer';
import type { AttendanceNotificationKind } from '../attendance/attendance-notification.events.js';
import { FOOD_HYGIENE_NOTICE_DAYS } from '../attendance/food-hygiene-status.js';
import {
  BRAND_CURRENCY,
  BRAND_CURRENCY_RULES,
} from '../common/constants/currency-rules.js';
import { PRODUCT_NAME } from '../common/constants/product.js';
import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import {
  currentI18n,
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { isLanguage, pickLanguage } from '../common/utils/language.js';
import { mailSender } from '../common/utils/mail-sender.js';
import { currencyFormat } from '../common/utils/money.js';
import { acceptsMarketing, notBanned } from '../common/utils/users.js';
import {
  customerRewardLines,
  customerRewardPath,
  type CustomerRewardNotice,
} from '../customer-rewards/customer-reward-text.js';
import type { HygieneTrainingMissedYear } from '../db/schema/attendance.js';
import { DEFAULT_LANGUAGE, type Language } from '../db/schema/enums.js';
import type { EmailCampaign } from '../db/schema/email-campaigns.js';
import type { EcpayAttemptRefundReason } from '../db/schema/ecpay-payment-attempts.js';
import type { UnitCode } from '../db/schema/inventory.js';
import type { MemberTier } from '../db/schema/member-tiers.js';
import type { PaymentMethod } from '../db/schema/orders.js';
import type { RefundChannel, RefundScope } from '../db/schema/refunds.js';
import {
  memberRoleEnum,
  organization,
  type MemberRole,
} from '../db/schema/organizations.js';
import type { ReservationCancelReason } from '../db/schema/reservations.js';
import { user, type User } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  MAINTENANCE_REMINDER_DAYS,
  servingsReached,
} from '../equipment/maintenance-due.js';
import type { SelfRefundKind } from '../ecpay/self-refunds.js';
import { SUPPLIER_BILL_REMINDER_DAYS } from '../inventory/supplier-billing.js';
import type {
  I18nPath,
  I18nTranslations,
} from '../generated/i18n.generated.js';
import { getRefundChannel } from '../orders/order-transitions.js';
import type { PayrollDataIssue } from '../payroll/payroll-rules.service.js';
import { YEARLY_PAYROLL_ITEM_URLS } from '../payroll/rule-source.js';
import type { IssuedMemberTierGifts } from '../member-tiers/member-tier-gifts.js';
import {
  MEMBER_TIER_GIFTS,
  MEMBER_TIER_RENEWAL_GIFTS,
  type MemberTierGift,
} from '../member-tiers/member-tiers.js';
import type { InvoicePeriodReportResponseDto } from '../reports/dto/invoice-period-report.dto.js';
import { GROUP_PARTY_SIZE } from '../reservations/reservation-rules.js';
import { UAParser } from 'ua-parser-js';

import { SendTestEmailDto } from './dto/send-test-email.dto.js';
import {
  unsubscribeToken,
  verifyUnsubscribeToken,
} from './unsubscribe-token.js';

export type EmailCampaignContent = Pick<
  EmailCampaign,
  'actionLabel' | 'actionPath' | 'body' | 'subject'
>;

type MarketingMailContent = {
  action: string | null;
  paragraphs: string[];
  path: string | null;
  subject: string;
  title: string;
};

const redact = (text: string) =>
  text
    .replace(/https?:\/\/\S+/g, '[url]')
    .replace(/([^\s<>"'@,;:])[^\s<>"'@,;:]*@/g, '$1***@');

const deviceOf = (request: Request | undefined, unknown: string) => {
  const result = new UAParser(
    request?.headers.get('user-agent') || undefined,
  ).getResult();
  return {
    browser_name: result.browser?.name || unknown,
    operating_system: result.os?.name || unknown,
  };
};

const authPageUrl = (
  homeUrl: string,
  page: string,
  { email, token, url }: { email: string; token: string; url: string },
) => {
  const callbackURL = new URL(url).searchParams.get('callbackURL');
  const params = new URLSearchParams({
    email,
    token,
    ...(callbackURL && { redirectTo: callbackURL }),
  });
  return `${homeUrl}/auth/${page}?${params.toString()}`;
};

const countryName = (code: string, lang: Language) => {
  try {
    return new Intl.DisplayNames(lang, { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
};

const formatAddress = (
  address: Pick<
    typeof organization.$inferSelect,
    | 'addressCountry'
    | 'addressLocality'
    | 'addressRegion'
    | 'extendedAddress'
    | 'postalCode'
    | 'streetAddress'
  >,
  lang: Language,
) => {
  const groups = [
    [address.streetAddress, address.extendedAddress],
    [address.addressLocality],
    [address.addressRegion],
    [address.postalCode],
    [countryName(address.addressCountry, lang)],
  ];

  return (lang === 'en' ? groups : groups.reverse())
    .flat()
    .filter(Boolean)
    .join(', ');
};

const sendFailure = (template: string, to: string, error: unknown) =>
  redact(
    `Failed to send ${template} email to ${to}: ${error instanceof Error ? error.message : String(error)}`,
  );

const hourRange = (hour: number) =>
  `${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00`;

type PointAdjustmentLine = {
  adjuster: string | null;
  member: string;
  points: number;
  reason: string | null;
};

const LOW_REVIEW_LINE_LIMIT = 10;
const SELF_REFUND_ALERT_PATHS: Record<SelfRefundKind, string> = {
  order: '/orders/list',
  prepaid: '/prepaid/purchases',
};
const INVOICE_ANOMALY_LINE_LIMIT = 10;
const LOW_REVIEW_COMMENT_MAX_GRAPHEMES = 100;

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme',
});

const truncateGraphemes = (value: string, max: number) => {
  const graphemes = Array.from(
    graphemeSegmenter.segment(value),
    ({ segment }) => segment,
  );
  return graphemes.length > max
    ? `${graphemes.slice(0, max).join('')}…`
    : value;
};

type DigestItem = string | { text: string; url: string };

type LowReviewLine = {
  orderNumber: string;
  rating: number;
  comment: string | null;
};

type LowStockLine = {
  name: string;
  inventoryLevel: string;
  lowStockThreshold: string;
  unitCode: UnitCode;
};

type ExpiryLine = {
  name: string;
  quantity: number;
  unitCode: UnitCode;
};

const EXPIRY_GROUPS = ['expiringToday', 'expired'] as const;

export type PriceChangeLine = {
  name: string;
  price: string;
  eligibleQuantity: string;
  eligibleQuantityUnitCode: UnitCode;
  changeRate: number;
};

type MaintenanceDueLine = {
  equipmentName: string;
  name: string;
  dueAt: Date | null;
  intervalServings: number | null;
  servingsSinceLast: number | null;
};

type SupplierBillDueLine = {
  supplierName: string;
  invoiceNumber: string | null;
  totalAmount: string;
  dueOn: string;
};

type FoodHygieneLine = { name: string; email: string };

type AccountMailRecipient = Pick<User, 'email' | 'name'> &
  Partial<Pick<User, 'lang'>>;

const ACCOUNT_MAIL_SUBJECTS = {
  'after-email-verification': 'mail.after_email_verification.subject',
  'on-existing-user-sign-up': 'mail.on_existing_user_sign_up.subject',
  'on-password-reset': 'mail.on_password_reset.subject',
  'on-two-factor-reset': 'mail.on_two_factor_reset.subject',
  'send-change-email-confirmation':
    'mail.send_change_email_confirmation.subject',
  'send-delete-account-verification':
    'mail.send_delete_account_verification.subject',
  'send-reset-password': 'mail.send_reset_password.subject',
  'send-two-factor-otp': 'mail.send_two_factor_otp.subject',
  'send-verification-email': 'mail.send_verification_email.subject',
} as const;

type AccountMailTemplate = keyof typeof ACCOUNT_MAIL_SUBJECTS;

// https://better-auth.com/docs/concepts/users-accounts#change-email
const isEmailChangeToken = (token: string | null | undefined): boolean => {
  const payload = token?.split('.')[1];
  if (!payload) return false;

  try {
    const { requestType } = JSON.parse(
      Buffer.from(payload, 'base64url').toString(),
    ) as { requestType?: string };

    return requestType === 'change-email-verification';
  } catch {
    return false;
  }
};

const NOTIFICATION_REASONS: Record<
  string,
  'revocation_reason' | 'swap_reason' | undefined
> = {
  revocation_requested: 'revocation_reason',
  swap_requested: 'swap_reason',
};

@Injectable()
export class MailsService {
  private readonly logger = new Logger(MailsService.name);
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    private readonly configService: ConfigService,
    i18n: I18nService<I18nTranslations>,
    private readonly mailerService: MailerService,
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  private get supportUrl(): string {
    return `mailto:${mailSender(this.configService)}`;
  }

  private languageFor(
    recipientLang: Language | undefined,
    request?: Request,
  ): Language {
    if (isLanguage(recipientLang)) return recipientLang;

    return (
      pickLanguage(request?.headers.get('accept-language')) ??
      this.configService.getOrThrow<Language>('FALLBACK_LANGUAGE')
    );
  }

  private async send(
    options: ISendMailOptions & { to: string; template: string },
  ): Promise<void> {
    await this.mailerService.sendMail(options).catch((error: unknown) => {
      this.logger.error(sendFailure(options.template, options.to, error));
    });
  }

  private async sendOrThrow(
    options: ISendMailOptions & { to: string; template: string },
  ): Promise<void> {
    await this.mailerService.sendMail(options).catch((error: unknown) => {
      throw new Error(sendFailure(options.template, options.to, error));
    });
  }

  private async sendAccountMail(
    template: AccountMailTemplate,
    { email, name, lang: recipientLang }: AccountMailRecipient,
    request: Request | undefined,
    context: (home_url: string) => Record<string, string>,
  ): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang, request);
    const home_url = `${this.configService.get<string>('NEXT_URL')}/${lang}`;

    await this.send({
      to: email,
      subject: this.i18n.t(ACCOUNT_MAIL_SUBJECTS[template], {
        args: { productName },
        lang,
      }),
      template,
      context: {
        ...deviceOf(request, this.i18n.t('mail.unknown_device', { lang })),
        home_url,
        i18nLang: lang,
        name,
        productName,
        support_url: this.supportUrl,
        ...context(home_url),
      },
    });
  }

  public async sendPointsExpiryReminder({
    userId,
    points,
    expiresAt,
  }: {
    userId: string;
    points: number;
    expiresAt: Date;
  }): Promise<boolean> {
    const member = await this.db.query.user.findFirst({
      columns: { email: true, lang: true },
      where: and(eq(user.id, userId), notBanned(new Date())),
    });
    if (!member) return false;

    const productName = PRODUCT_NAME;
    const template = 'points-expiry-reminder';
    const lang = this.languageFor(member.lang);
    const baseUrl = this.configService.get<string>('NEXT_URL');
    const url = `${baseUrl}/${lang}/auth/points/transactions`;
    const options = { lang };
    const translate = {
      args: {
        date: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          timeZone: PLATFORM_TIMEZONE,
        }).format(expiresAt),
        points: new Intl.NumberFormat(lang).format(points),
        productName,
      },
      lang,
    };

    await this.sendOrThrow({
      to: member.email,
      subject: this.i18n.t('mail.points_expiry_reminder.subject', translate),
      template,
      context: {
        action: this.i18n.t('mail.points_expiry_reminder.action', options),
        home_url: `${baseUrl}/${lang}`,
        i18nLang: lang,
        intro: this.i18n.t('mail.points_expiry_reminder.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.points_expiry_reminder.salutation',
          translate,
        ),
        title: this.i18n.t('mail.points_expiry_reminder.title', options),
        trouble_hint: this.i18n.t(
          'mail.points_expiry_reminder.trouble_hint',
          options,
        ),
        url,
      },
    });

    return true;
  }

  public async sendMemberTierChanged(
    member: Pick<User, 'email' | 'id' | 'lang'>,
    {
      expiresAt,
      fromTier,
      gifts,
      kind,
      returnOffer,
      toTier,
    }: {
      expiresAt: Date;
      fromTier: MemberTier;
      gifts: IssuedMemberTierGifts | null;
      kind: 'expired' | 'refund' | 'retained' | 'upgraded';
      returnOffer: { gift: MemberTierGift | null; points: number } | null;
      toTier: MemberTier;
    },
  ): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(member.lang);
    const baseUrl = this.configService.get<string>('NEXT_URL');
    const options = { lang };
    const dateFormat = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      timeZone: PLATFORM_TIMEZONE,
    });
    const translate = {
      args: {
        date: dateFormat.format(expiresAt),
        fromTier: this.i18n.t(`common.memberTiers.${fromTier}`, options),
        discount: this.wholeBrandMoney(
          BRAND_CURRENCY_RULES.memberTierRenewalDiscount,
          lang,
        ),
        giftCount: gifts?.freeDrink,
        // 到期當下即失效，寫最後可用的那天
        giftDate:
          gifts && dateFormat.format(new Date(gifts.expiresAt.getTime() - 1)),
        productName,
        toTier: this.i18n.t(`common.memberTiers.${toTier}`, options),
      },
      lang,
    };
    const giftLines =
      kind === 'refund'
        ? [this.i18n.t('mail.member_tier_changed.refund.gift', translate)]
        : MEMBER_TIER_GIFTS.filter((gift) => gifts?.[gift]).map((gift) =>
            this.i18n.t(`mail.member_tier_changed.gift.${gift}`, translate),
          );
    const validUntil =
      toTier === 'starter'
        ? null
        : this.i18n.t('mail.member_tier_changed.valid_until', translate);

    const returnGift = returnOffer?.gift;
    if (
      returnGift &&
      (await this.sendMarketingMail(member.id, () => ({
        action: this.i18n.t('mail.member_tier_changed.action', options),
        paragraphs: [
          this.i18n.t('mail.member_tier_changed.expired.intro', translate),
          this.returnOfferText(
            { gift: returnGift, points: returnOffer.points, tier: fromTier },
            lang,
          ),
          ...(validUntil ? [validUntil] : []),
        ],
        path: '/auth/points/tier',
        subject: this.i18n.t(
          'mail.member_tier_changed.expired.subject',
          translate,
        ),
        title: this.i18n.t('mail.member_tier_changed.expired.title', options),
      })))
    )
      return;

    await this.sendOrThrow({
      to: member.email,
      subject: this.i18n.t(
        `mail.member_tier_changed.${kind}.subject`,
        translate,
      ),
      template: 'member-tier-changed',
      context: {
        action: this.i18n.t('mail.member_tier_changed.action', options),
        gifts: giftLines,
        home_url: `${baseUrl}/${lang}`,
        i18nLang: lang,
        intro: this.i18n.t(`mail.member_tier_changed.${kind}.intro`, translate),
        productName,
        salutation: this.i18n.t(
          'mail.member_tier_changed.salutation',
          translate,
        ),
        title: this.i18n.t(`mail.member_tier_changed.${kind}.title`, options),
        trouble_hint: this.i18n.t(
          'mail.member_tier_changed.trouble_hint',
          options,
        ),
        url: `${baseUrl}/${lang}/auth/points/tier`,
        valid_until: validUntil,
      },
    });
  }

  public async sendCustomerReward(
    member: Pick<User, 'email' | 'lang'>,
    kind: 'issued' | 'revoked',
    rewards: CustomerRewardNotice[],
  ): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(member.lang);
    const home_url = `${this.configService.get<string>('NEXT_URL')}/${lang}`;
    const options = { lang };
    const translate = { args: { productName }, lang };

    await this.sendOrThrow({
      to: member.email,
      subject: this.i18n.t(`mail.customer_reward.${kind}.subject`, options),
      template: 'customer-reward',
      context: {
        action: this.i18n.t('mail.customer_reward.action', options),
        home_url,
        i18nLang: lang,
        intro: this.i18n.t(`mail.customer_reward.${kind}.intro`, translate),
        productName,
        rewards: customerRewardLines(this.i18n, rewards, lang),
        salutation: this.i18n.t('mail.customer_reward.salutation', translate),
        title: this.i18n.t(`mail.customer_reward.${kind}.title`, options),
        trouble_hint: this.i18n.t('mail.customer_reward.trouble_hint', options),
        url: `${home_url}${customerRewardPath(rewards)}`,
      },
    });
  }

  public async sendMemberTierRetentionReminder({
    expiresAt,
    points,
    tier,
    userId,
  }: {
    expiresAt: Date;
    points: number;
    tier: MemberTier;
    userId: string;
  }): Promise<boolean> {
    const renewalGift = MEMBER_TIER_RENEWAL_GIFTS[tier];

    return this.sendMarketingMail(userId, (lang) => {
      const translate = {
        args: {
          amount: this.wholeBrandMoney(
            points * BRAND_CURRENCY_RULES.amountPerPoint,
            lang,
          ),
          date: new Intl.DateTimeFormat(lang, {
            dateStyle: 'medium',
            timeZone: PLATFORM_TIMEZONE,
          }).format(expiresAt),
          discount: this.wholeBrandMoney(
            BRAND_CURRENCY_RULES.memberTierRenewalDiscount,
            lang,
          ),
          points: new Intl.NumberFormat(lang).format(points),
          tier: this.i18n.t(`common.memberTiers.${tier}`, { lang }),
        },
        lang,
      };

      return {
        action: this.i18n.t('mail.member_tier_retention.action', translate),
        paragraphs: [
          this.i18n.t('mail.member_tier_retention.intro', translate),
          ...(renewalGift
            ? [
                this.i18n.t(
                  `mail.member_tier_retention.gift.${renewalGift}`,
                  translate,
                ),
              ]
            : []),
        ],
        path: '/auth/points/tier',
        subject: this.i18n.t('mail.member_tier_retention.subject', translate),
        title: this.i18n.t('mail.member_tier_retention.title', translate),
      };
    });
  }

  public async sendEmailCampaign(
    userId: string,
    campaign: EmailCampaignContent,
  ): Promise<boolean> {
    return this.sendMarketingMail(userId, (lang) =>
      this.emailCampaignMail(campaign, lang),
    );
  }

  public async sendEmailCampaignTest(
    recipient: Pick<User, 'email' | 'id'>,
    campaign: EmailCampaignContent,
    lang: Language,
  ): Promise<void> {
    const { subject, ...content } = this.emailCampaignMail(campaign, lang);

    await this.sendMarketing(recipient, lang, {
      ...content,
      subject: this.i18n.t('mail.marketing.test_subject', {
        args: { subject },
        lang,
      }),
    });
  }

  private emailCampaignMail(
    { actionLabel, actionPath, body, subject }: EmailCampaignContent,
    lang: Language,
  ): MarketingMailContent {
    const contentLang = subject[lang]?.trim() ? lang : DEFAULT_LANGUAGE;
    const title = subject[contentLang] ?? '';

    return {
      action: actionLabel?.[contentLang] ?? null,
      paragraphs: (body[contentLang] ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
      path: actionPath,
      subject: title,
      title,
    };
  }

  public async unsubscribe(token: string): Promise<void> {
    const userId = verifyUnsubscribeToken(token);
    if (!userId)
      throw new BadRequestException({
        error: 'Bad Request',
        code: 'unsubscribeLinkInvalid',
        message:
          currentI18n()?.t('common.exceptions.unsubscribeLinkInvalid') ??
          'unsubscribeLinkInvalid',
      });

    await this.db
      .update(user)
      .set({ emailSubscribed: false })
      .where(and(eq(user.id, userId), eq(user.emailSubscribed, true)));
  }

  public unsubscribePageUrl(token: string, lang?: Language): string {
    const homeUrl = [this.configService.get<string>('NEXT_URL'), lang]
      .filter(Boolean)
      .join('/');

    return `${homeUrl}/unsubscribe?${new URLSearchParams({ token })}`;
  }

  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=I0050021&flno=20
  private wholeBrandMoney(amount: number, lang: Language): string {
    return new Intl.NumberFormat(lang, {
      style: 'currency',
      currency: BRAND_CURRENCY,
      maximumFractionDigits: 0,
    }).format(amount);
  }

  private returnOfferText(
    {
      gift,
      points,
      tier,
    }: { gift: MemberTierGift; points: number; tier: MemberTier },
    lang: Language,
  ): string {
    return this.i18n.t(`mail.member_tier_changed.return.${gift}`, {
      args: {
        amount: this.wholeBrandMoney(
          points * BRAND_CURRENCY_RULES.amountPerPoint,
          lang,
        ),
        discount: this.wholeBrandMoney(
          BRAND_CURRENCY_RULES.memberTierRenewalDiscount,
          lang,
        ),
        points: new Intl.NumberFormat(lang).format(points),
        tier: this.i18n.t(`common.memberTiers.${tier}`, { lang }),
      },
      lang,
    });
  }

  private async sendMarketingMail(
    userId: string,
    contentFor: (lang: Language) => MarketingMailContent,
  ): Promise<boolean> {
    const member = await this.db.query.user.findFirst({
      columns: { email: true, id: true, lang: true },
      where: and(eq(user.id, userId), acceptsMarketing(new Date())),
    });
    if (!member) return false;

    const lang = this.languageFor(member.lang);
    await this.sendMarketing(member, lang, contentFor(lang));

    return true;
  }

  private async sendMarketing(
    { email, id }: Pick<User, 'email' | 'id'>,
    lang: Language,
    { action, paragraphs, path, subject, title }: MarketingMailContent,
  ): Promise<void> {
    const productName = PRODUCT_NAME;
    const home_url = `${this.configService.get<string>('NEXT_URL')}/${lang}`;
    const options = { lang };
    const token = unsubscribeToken(id);

    await this.sendOrThrow({
      to: email,
      subject,
      template: 'marketing',
      // https://support.google.com/mail/answer/81126
      headers: {
        'List-Unsubscribe': `<${this.configService.get<string>('BETTER_AUTH_URL')}/api/email-subscriptions/unsubscribe?${new URLSearchParams({ token })}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      context: {
        action,
        home_url,
        i18nLang: lang,
        paragraphs,
        preheader: paragraphs[0] ?? title,
        productName,
        salutation: this.i18n.t('mail.marketing.salutation', {
          args: { productName },
          lang,
        }),
        title,
        trouble_hint: this.i18n.t('mail.marketing.trouble_hint', options),
        unsubscribe: this.i18n.t('mail.marketing.unsubscribe', options),
        unsubscribe_hint: this.i18n.t(
          'mail.marketing.unsubscribe_hint',
          options,
        ),
        unsubscribe_url: this.unsubscribePageUrl(token, lang),
        url: path === null ? null : `${home_url}${path}`,
      },
    });
  }

  public async sendNameRejected(
    member: Pick<User, 'email' | 'lang'>,
  ): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(member.lang);
    const baseUrl = this.configService.get<string>('NEXT_URL');
    const options = { lang };

    await this.sendOrThrow({
      to: member.email,
      subject: this.i18n.t('mail.name_rejected.subject', options),
      template: 'name-rejected',
      context: {
        action: this.i18n.t('mail.name_rejected.action', options),
        home_url: `${baseUrl}/${lang}`,
        i18nLang: lang,
        intro: this.i18n.t('mail.name_rejected.intro', options),
        productName,
        salutation: this.i18n.t('mail.name_rejected.salutation', {
          args: { productName },
          lang,
        }),
        title: this.i18n.t('mail.name_rejected.title', options),
        trouble_hint: this.i18n.t('mail.name_rejected.trouble_hint', options),
        url: `${baseUrl}/${lang}/auth/settings`,
      },
    });
  }

  public async afterEmailVerification(
    { user }: { user: AccountMailRecipient },
    request?: Request,
  ): Promise<void> {
    if (
      request &&
      isEmailChangeToken(new URL(request.url).searchParams.get('token'))
    )
      return;

    await this.sendAccountMail(
      'after-email-verification',
      user,
      request,
      (home_url) => ({ url: home_url }),
    );
  }

  public async onExistingUserSignUp(
    { user }: { user: AccountMailRecipient },
    request?: Request,
  ): Promise<void> {
    await this.sendAccountMail(
      'on-existing-user-sign-up',
      user,
      request,
      (home_url) => ({ sign_in_url: `${home_url}/auth/sign-in` }),
    );
  }

  public async onPasswordReset(
    { user }: { user: AccountMailRecipient },
    request?: Request,
  ): Promise<void> {
    await this.sendAccountMail(
      'on-password-reset',
      user,
      request,
      (home_url) => ({ sign_in_url: `${home_url}/auth/sign-in` }),
    );
  }

  public async onTwoFactorReset({
    user,
  }: {
    user: AccountMailRecipient;
  }): Promise<void> {
    await this.sendAccountMail(
      'on-two-factor-reset',
      user,
      undefined,
      (home_url) => ({ url: `${home_url}/auth/settings` }),
    );
  }

  public async sendChangeEmailConfirmation(
    {
      user,
      newEmail,
      url,
      token,
    }: {
      user: AccountMailRecipient;
      newEmail: string;
      url: string;
      token: string;
    },
    request?: Request,
  ): Promise<void> {
    await this.sendAccountMail(
      'send-change-email-confirmation',
      user,
      request,
      (home_url) => ({
        newEmail,
        url: authPageUrl(home_url, 'verify-email', {
          email: user.email,
          token,
          url,
        }),
      }),
    );
  }

  public async sendDeleteAccountVerification(
    {
      user,
      url,
      token,
    }: { user: AccountMailRecipient; url: string; token: string },
    request?: Request,
  ): Promise<void> {
    await this.sendAccountMail(
      'send-delete-account-verification',
      user,
      request,
      (home_url) => ({
        url: authPageUrl(home_url, 'delete-account', {
          email: user.email,
          token,
          url,
        }),
      }),
    );
  }

  public async sendInvitationEmail(
    {
      id,
      email,
      role,
      organization: { id: organizationId, name: organizationName },
      inviter: {
        user: { name: inviterName },
      },
    }: {
      id: string;
      email: string;
      role: string;
      organization: { id: string; name: string };
      inviter: { user: { name: string; email: string } };
    },
    request?: Request,
  ): Promise<void> {
    const productName = PRODUCT_NAME;

    const baseUrl = this.configService.get<string>('NEXT_URL');
    const invitee = await this.db.query.user.findFirst({
      columns: { lang: true },
      where: and(
        eq(user.email, email.toLowerCase()),
        eq(user.emailVerified, true),
      ),
    });
    const lang = this.languageFor(invitee?.lang, request);
    const home_url = `${baseUrl}/${lang}`;
    const support_url = this.supportUrl;
    const store = await this.db.query.organization.findFirst({
      columns: {
        addressCountry: true,
        addressLocality: true,
        addressRegion: true,
        extendedAddress: true,
        postalCode: true,
        streetAddress: true,
      },
      where: eq(organization.id, organizationId),
    });

    const inviteParams = new URLSearchParams({ email, id });
    const invite_url = `${baseUrl}/${lang}/auth/accept-invitation?${inviteParams.toString()}`;

    await this.send({
      to: email,
      subject: this.i18n.t('mail.organization_invitation.subject', {
        args: { organizationName, productName },
        lang,
      }),
      template: 'organization-invitation',
      context: {
        home_url,
        i18nLang: lang,
        inviterName,
        organizationAddress: store ? formatAddress(store, lang) : '',
        organizationName,
        productName,
        role: (memberRoleEnum.enumValues as readonly string[]).includes(role)
          ? this.i18n.t(
              `mail.organization_invitation.roles.${role as MemberRole}`,
              { lang },
            )
          : role,
        support_url,
        url: invite_url,
      },
    });
  }

  public async sendResetPassword(
    {
      user,
      url,
      token,
    }: { user: AccountMailRecipient; url: string; token: string },
    request?: Request,
  ): Promise<void> {
    await this.sendAccountMail(
      'send-reset-password',
      user,
      request,
      (home_url) => ({
        url: authPageUrl(home_url, 'reset-password', {
          email: user.email,
          token,
          url,
        }),
      }),
    );
  }

  public async sendTestEmail(
    { email }: SendTestEmailDto,
    recipientLang: Language | undefined,
  ): Promise<void> {
    const lang = this.languageFor(recipientLang);
    const text = this.i18n.t('mail.smtp_test.text', { lang });

    await this.mailerService
      .sendMail({
        to: email,
        subject: this.i18n.t('mail.smtp_test.subject', {
          args: { productName: PRODUCT_NAME },
          lang,
        }),
        text,
        html: `<b>${text}</b>`,
      })
      .catch((error: unknown) => {
        const { code, responseCode }: Partial<NodemailerError> =
          error instanceof Error ? error : {};
        throw new BadGatewayException({
          error: 'Bad Gateway',
          message: this.i18n.t('common.exceptions.smtpTestFailed', {
            lang: I18nContext.current()?.lang,
          }),
          smtp: { code, responseCode },
        });
      });
  }

  public async sendTwoFactorOtp(
    { user, otp }: { user: AccountMailRecipient; otp: string },
    request?: Request,
  ): Promise<void> {
    await this.sendAccountMail('send-two-factor-otp', user, request, () => ({
      otp,
    }));
  }

  public async sendVerificationEmail(
    {
      user,
      url,
      token,
    }: { user: AccountMailRecipient; url: string; token: string },
    request?: Request,
  ): Promise<void> {
    if (isEmailChangeToken(token))
      return this.sendChangeEmailConfirmation(
        { user, newEmail: user.email, url, token },
        request,
      );

    await this.sendAccountMail(
      'send-verification-email',
      user,
      request,
      (home_url) => ({
        url: authPageUrl(home_url, 'verify-email', {
          email: user.email,
          token,
          url,
        }),
      }),
    );
  }

  public async sendAttendanceNotification({
    recipient: { email, lang },
    direction,
    kind,
    employeeName,
    organizationName,
    path,
    reason = '',
    reviewerName = '',
    startsAt,
    endsAt,
    offered,
    status = 'approved',
  }: {
    recipient: { email: string; lang: Language };
    direction:
      | 'submitted'
      | 'reviewed'
      | 'revocation_requested'
      | 'revocation_approved'
      | 'revocation_rejected'
      | 'swap_requested'
      | 'release_approved'
      | 'release_filled';
    kind: AttendanceNotificationKind;
    employeeName: string;
    organizationName: string;
    path: string;
    reason?: string;
    reviewerName?: string;
    startsAt: Date;
    endsAt: Date;
    offered?: { startsAt: Date; endsAt: Date };
    status?: 'approved' | 'rejected';
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const periodFormat = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      hourCycle: 'h23',
      timeStyle: 'short',
      timeZone: PLATFORM_TIMEZONE,
    });
    const args = {
      employeeName,
      organizationName,
      period: periodFormat.formatRange(startsAt, endsAt),
      offeredPeriod: offered
        ? periodFormat.formatRange(offered.startsAt, offered.endsAt)
        : '',
      productName,
      requestName: this.i18n.t(
        `mail.attendance_notification.kinds.${kind}`,
        options,
      ),
      result: this.i18n.t(
        `mail.attendance_notification.results.${status}`,
        options,
      ),
      reviewerName,
    };
    const translate = { args, lang };

    await this.send({
      to: email,
      subject: this.i18n.t(
        `mail.attendance_notification.${direction}.subject`,
        translate,
      ),
      template: 'attendance-notification',
      context: {
        action: this.i18n.t(
          `mail.attendance_notification.${direction}.action`,
          options,
        ),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          `mail.attendance_notification.${direction}.intro`,
          translate,
        ),
        productName,
        reason:
          reason &&
          this.i18n.t(
            `mail.attendance_notification.${NOTIFICATION_REASONS[direction] ?? 'reason'}`,
            { args: { reason }, lang },
          ),
        salutation: this.i18n.t(
          'mail.attendance_notification.salutation',
          translate,
        ),
        title: this.i18n.t(
          `mail.attendance_notification.${direction}.title`,
          translate,
        ),
        trouble_hint: this.i18n.t(
          'mail.attendance_notification.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendAnnualLeaveEntitlement({
    recipient: { email, lang },
    organizationName,
    path,
    periodStart,
    periodEnd,
    grantedMinutes,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    path: string;
    periodStart: Date;
    periodEnd: Date;
    grantedMinutes: number;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const hours = Math.floor(grantedMinutes / 60);
    const minutes = grantedMinutes % 60;
    const args = {
      duration: this.i18n.t(
        minutes
          ? 'mail.annual_leave_entitlement.duration_minutes'
          : 'mail.annual_leave_entitlement.duration',
        { args: { hours, minutes }, lang },
      ),
      organizationName,
      period: new Intl.DateTimeFormat(lang, {
        dateStyle: 'medium',
        timeZone: PLATFORM_TIMEZONE,
      }).formatRange(periodStart, new Date(periodEnd.getTime() - 1)),
      productName,
    };
    const translate = { args, lang };

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.annual_leave_entitlement.subject', translate),
      template: 'attendance-notification',
      context: {
        action: this.i18n.t('mail.annual_leave_entitlement.action', options),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.annual_leave_entitlement.intro', translate),
        productName,
        reason: this.i18n.t('mail.annual_leave_entitlement.rules', options),
        salutation: this.i18n.t(
          'mail.attendance_notification.salutation',
          translate,
        ),
        title: this.i18n.t('mail.annual_leave_entitlement.title', translate),
        trouble_hint: this.i18n.t(
          'mail.attendance_notification.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendMissingClockOut({
    recipient: { email, lang },
    organizationName,
    path,
    startsAt,
    endsAt,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    path: string;
    startsAt: Date;
    endsAt: Date;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: {
        organizationName,
        period: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          hourCycle: 'h23',
          timeStyle: 'short',
          timeZone: PLATFORM_TIMEZONE,
        }).formatRange(startsAt, endsAt),
        productName,
      },
      lang,
    };

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.missing_clock_out.subject', translate),
      template: 'attendance-notification',
      context: {
        action: this.i18n.t('mail.missing_clock_out.action', options),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.missing_clock_out.intro', translate),
        productName,
        reason: this.i18n.t('mail.missing_clock_out.rules', options),
        salutation: this.i18n.t(
          'mail.attendance_notification.salutation',
          translate,
        ),
        title: this.i18n.t('mail.missing_clock_out.title', translate),
        trouble_hint: this.i18n.t(
          'mail.attendance_notification.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendShiftsPublished({
    announcement = 'shifts_published',
    recipient: { email, lang },
    organizationName,
    path,
    period,
    previousPeriod,
    shiftCount,
  }: {
    announcement?:
      | 'availability_requested'
      | 'open_shifts_available'
      | 'shift_rescheduled'
      | 'shifts_cancelled'
      | 'shifts_published';
    recipient: { email: string; lang: Language };
    organizationName: string;
    path: string;
    period?: string;
    previousPeriod?: string;
    shiftCount?: string;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: {
        organizationName,
        period,
        previousPeriod,
        productName,
        shiftCount,
      },
      lang,
    };

    await this.send({
      to: email,
      subject: this.i18n.t(`mail.${announcement}.subject`, translate),
      template: 'attendance-notification',
      context: {
        action: this.i18n.t(`mail.${announcement}.action`, options),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(`mail.${announcement}.intro`, translate),
        productName,
        salutation: this.i18n.t(
          'mail.attendance_notification.salutation',
          translate,
        ),
        title: this.i18n.t(`mail.${announcement}.title`, options),
        trouble_hint: this.i18n.t(
          'mail.attendance_notification.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendUnmatchedPaymentRefund({
    alert,
    path,
    recipient: { email, lang: recipientLang },
  }: {
    alert: {
      amount: string | null;
      currency: string;
      merchantTradeNo: string;
      orderNumber: string;
      organizationName: string;
      paymentMethod: PaymentMethod;
      refundError: string | null;
      refundReason: EcpayAttemptRefundReason | null;
      refundStatus: 'failed' | 'manual';
      tradeNo: string | null;
    };
    path: string;
    recipient: { email: string; lang: Language | null };
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const paymentMethod = this.i18n.t(
      `common.reports.paymentMethods.${alert.paymentMethod}`,
      options,
    );
    const manualPlatform =
      alert.refundStatus === 'manual' &&
      (alert.paymentMethod === 'iPASS' ||
        alert.paymentMethod === 'Jkopay' ||
        alert.paymentMethod === 'TWQR' ||
        alert.paymentMethod === 'WeiXin')
        ? alert.paymentMethod
        : null;
    const translate = {
      args: {
        orderNumber: alert.orderNumber,
        organizationName: alert.organizationName,
        paymentMethod,
        productName,
        where: manualPlatform
          ? this.i18n.t(
              `mail.unmatched_payment_refund.where.${manualPlatform}`,
              options,
            )
          : '',
      },
      lang,
    };
    const line = (
      key:
        | 'amount'
        | 'error'
        | 'merchant_trade_no'
        | 'payment_method'
        | 'reason'
        | 'trade_no',
      args: Record<string, string>,
    ) => this.i18n.t(`mail.unmatched_payment_refund.${key}`, { args, lang });

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.unmatched_payment_refund.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.unmatched_payment_refund.action', options),
        groups: [
          {
            heading: this.i18n.t(
              'mail.unmatched_payment_refund.details',
              options,
            ),
            items: [
              line('payment_method', { paymentMethod }),
              ...(alert.tradeNo
                ? [line('trade_no', { tradeNo: alert.tradeNo })]
                : []),
              line('merchant_trade_no', {
                merchantTradeNo: alert.merchantTradeNo,
              }),
              ...(alert.amount
                ? [
                    line('amount', {
                      amount: currencyFormat(lang, alert.currency).format(
                        Number(alert.amount),
                      ),
                    }),
                  ]
                : []),
              ...(alert.refundReason
                ? [
                    line('reason', {
                      reason: this.i18n.t(
                        `mail.unmatched_payment_refund.reasons.${alert.refundReason}`,
                        options,
                      ),
                    }),
                  ]
                : []),
              ...(alert.refundStatus === 'failed' && alert.refundError
                ? [line('error', { error: alert.refundError })]
                : []),
              this.i18n.t('mail.unmatched_payment_refund.keep_hint', options),
            ],
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: manualPlatform
          ? this.i18n.t('mail.unmatched_payment_refund.intro_manual', translate)
          : this.i18n.t(
              'mail.unmatched_payment_refund.intro_failed',
              translate,
            ),
        productName,
        salutation: this.i18n.t(
          'mail.unmatched_payment_refund.salutation',
          translate,
        ),
        title: this.i18n.t('mail.unmatched_payment_refund.title', options),
        trouble_hint: this.i18n.t(
          'mail.unmatched_payment_refund.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendInvoiceIssueFailed({
    alert,
    path,
    recipient: { email, lang: recipientLang },
  }: {
    alert: {
      merchantMissing: boolean;
      orderNumber: string;
      organizationName: string;
      rejection: string | null;
      unissued: number;
    };
    path: string;
    recipient: { email: string; lang: Language | null };
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const translate = {
      args: {
        orderNumber: alert.orderNumber,
        organizationName: alert.organizationName,
        productName,
        rejection: alert.rejection ?? '',
        unissued: alert.unissued,
      },
      lang,
    };
    const text = (
      key: keyof I18nTranslations['mail']['invoice_issue_failed'],
    ) => this.i18n.t(`mail.invoice_issue_failed.${key}`, translate);

    await this.sendOrThrow({
      to: email,
      subject: text('subject'),
      template: 'digest',
      context: {
        action: text('action'),
        groups: [
          {
            heading: text('details'),
            items: [
              text('unissued'),
              text(
                alert.merchantMissing
                  ? 'merchant_missing'
                  : alert.rejection
                    ? 'rejection'
                    : 'no_response',
              ),
            ],
          },
          {
            heading: text('check'),
            items: alert.merchantMissing
              ? [text('check_merchant')]
              : alert.rejection
                ? [text('check_words'), text('check_buyer'), text('keep_hint')]
                : [text('check_ecpay')],
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: text('intro'),
        productName,
        salutation: text('salutation'),
        title: text('title'),
        trouble_hint: text('trouble_hint'),
        url,
      },
    });
  }

  public async sendInvoiceNumberRangeAlert({
    issue,
    path,
    recipient: { email, lang: recipientLang },
  }: {
    issue: {
      kind: 'exhausted' | 'low' | 'nextTermMissing' | 'syncFailed';
      organizationName: string;
      period: string;
      reason: string | null;
      remaining: number;
    };
    path: string;
    recipient: { email: string; lang: Language | null };
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const translate = {
      args: {
        organizationName: issue.organizationName,
        period: issue.period,
        productName,
        reason: issue.reason ?? '',
        remaining: issue.remaining,
      },
      lang,
    };
    const text = (
      key: Exclude<
        keyof I18nTranslations['mail']['invoice_numbers'],
        typeof issue.kind
      >,
    ) => this.i18n.t(`mail.invoice_numbers.${key}`, translate);
    const title = this.i18n.t(
      `mail.invoice_numbers.${issue.kind}.title`,
      translate,
    );

    await this.sendOrThrow({
      to: email,
      subject: title,
      template: 'digest',
      context: {
        action: text('action'),
        groups: [
          {
            heading: text('steps'),
            items:
              issue.kind === 'syncFailed'
                ? [
                    ...(issue.reason ? [text('reason')] : []),
                    text('step_check'),
                    text('step_retry'),
                  ]
                : [
                    text(
                      issue.kind === 'nextTermMissing'
                        ? 'step_next'
                        : 'step_more',
                    ),
                    text('step_authorize'),
                  ],
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          `mail.invoice_numbers.${issue.kind}.intro`,
          translate,
        ),
        productName,
        salutation: text('salutation'),
        title,
        trouble_hint: text('trouble_hint'),
        url,
      },
    });
  }

  public async sendChecklistReminder({
    checklists,
    deadline,
    organizationName,
    path,
    recipient: { email, lang },
  }: {
    checklists: { filled: number; name: string; total: number }[];
    deadline: Date;
    organizationName: string;
    path: string;
    recipient: { email: string; lang: Language };
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const translate = {
      args: {
        deadline: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: PLATFORM_TIMEZONE,
        }).format(deadline),
        organizationName,
        productName,
      },
      lang,
    };
    const text = (
      key: Exclude<
        keyof I18nTranslations['mail']['checklist_reminder'],
        'item'
      >,
    ) => this.i18n.t(`mail.checklist_reminder.${key}`, translate);

    await this.sendOrThrow({
      to: email,
      subject: text('subject'),
      template: 'digest',
      context: {
        action: text('action'),
        groups: [
          {
            heading: text('checklists'),
            items: checklists.map((checklist) =>
              this.i18n.t('mail.checklist_reminder.item', {
                args: checklist,
                lang,
              }),
            ),
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: text('intro'),
        productName,
        salutation: text('salutation'),
        title: text('title'),
        trouble_hint: text('trouble_hint'),
        url,
      },
    });
  }

  public async sendLowStockDigest({
    recipient: { email, lang },
    organizationName,
    path,
    ingredients,
    ...expiry
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    path: string;
    ingredients: {
      name: string;
      inventoryLevel: string;
      lowStockThreshold: string;
      unitCode: UnitCode;
      supplierId: string | null;
      supplierName: string | null;
    }[];
    expiringToday: ExpiryLine[];
    expired: ExpiryLine[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const lowStock = ingredients.length > 0;
    const translate = {
      args: {
        count: lowStock
          ? ingredients.length
          : new Set(
              EXPIRY_GROUPS.flatMap((key) =>
                expiry[key].map(({ name }) => name),
              ),
            ).size,
        organizationName,
        productName,
      },
      lang,
    };
    const numberFormat = new Intl.NumberFormat(lang, {
      maximumFractionDigits: 3,
    });
    const groups = new Map<
      string | null,
      { supplierName: string | null; items: string[] }
    >();

    for (const {
      name,
      inventoryLevel,
      lowStockThreshold,
      unitCode,
      supplierId,
      supplierName,
    } of ingredients) {
      const item = this.lowStockLine(lang, numberFormat, {
        name,
        inventoryLevel,
        lowStockThreshold,
        unitCode,
      });

      groups.set(supplierId, {
        supplierName,
        items: [...(groups.get(supplierId)?.items ?? []), item],
      });
    }

    await this.sendOrThrow({
      to: email,
      subject: lowStock
        ? this.i18n.t('mail.low_stock_digest.subject', translate)
        : this.i18n.t('mail.low_stock_digest.expiry_subject', translate),
      template: 'digest',
      context: {
        action: lowStock
          ? this.i18n.t('mail.low_stock_digest.action', options)
          : this.i18n.t('mail.low_stock_digest.expiry_action', options),
        groups: [
          ...[...groups.values()].map(({ supplierName, items }) => ({
            heading:
              supplierName ??
              this.i18n.t('mail.low_stock_digest.no_supplier', options),
            items,
          })),
          ...this.expiryGroups(
            lang,
            numberFormat,
            {
              expiringToday: 'mail.low_stock_digest.expiring_today',
              expired: 'mail.low_stock_digest.expired',
            },
            expiry,
          ).map(([heading, ...items]) => ({ heading, items })),
        ],
        home_url: url,
        i18nLang: lang,
        intro: lowStock
          ? this.i18n.t('mail.low_stock_digest.intro', translate)
          : this.i18n.t('mail.low_stock_digest.expiry_intro', translate),
        productName,
        salutation: this.i18n.t('mail.low_stock_digest.salutation', translate),
        title: lowStock
          ? this.i18n.t('mail.low_stock_digest.title', options)
          : this.i18n.t('mail.low_stock_digest.expiry_title', options),
        trouble_hint: this.i18n.t(
          'mail.low_stock_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendPriceChangeDigest({
    recipient: { email, lang },
    organizationName,
    currency,
    path,
    threshold,
    ingredients,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    currency: string;
    path: string;
    threshold: number;
    ingredients: PriceChangeLine[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const money = currencyFormat(lang, currency);
    const quantity = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
    const rate = new Intl.NumberFormat(lang, {
      style: 'percent',
      maximumFractionDigits: 1,
      signDisplay: 'exceptZero',
    });
    const translate = {
      args: {
        count: ingredients.length,
        organizationName,
        productName,
        threshold: new Intl.NumberFormat(lang, { style: 'percent' }).format(
          threshold,
        ),
      },
      lang,
    };
    const groups = (
      [
        [
          'mail.price_change_digest.increased',
          ingredients.filter(({ changeRate }) => changeRate > 0),
        ],
        [
          'mail.price_change_digest.decreased',
          ingredients.filter(({ changeRate }) => changeRate < 0),
        ],
      ] as const
    ).flatMap(([heading, lines]) =>
      lines.length
        ? [
            {
              heading: this.i18n.t(heading, {
                args: { count: lines.length },
                lang,
              }),
              items: lines.map((line) =>
                this.i18n.t('mail.price_change_digest.item', {
                  args: {
                    name: line.name,
                    price: money.format(Number(line.price)),
                    quantity: quantity.format(Number(line.eligibleQuantity)),
                    rate: rate.format(line.changeRate),
                    unit: this.i18n.t(
                      `mail.low_stock_digest.units.${line.eligibleQuantityUnitCode}`,
                      options,
                    ),
                  },
                  lang,
                }),
              ),
            },
          ]
        : [],
    );

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.price_change_digest.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.price_change_digest.action', options),
        groups,
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.price_change_digest.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.price_change_digest.salutation',
          translate,
        ),
        title: this.i18n.t('mail.price_change_digest.title', options),
        trouble_hint: this.i18n.t(
          'mail.price_change_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendPurchaseOrder({
    email,
    filename,
    lang,
    note,
    organizationName,
    pdf,
    supplierName,
  }: {
    email: string;
    filename: string;
    lang: Language;
    note: string | null;
    organizationName: string;
    pdf: Buffer;
    supplierName: string;
  }): Promise<void> {
    const options = { lang };
    const translate = {
      args: { note, organizationName, supplierName },
      lang,
    };

    // https://nodemailer.com/message/attachments
    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.purchase_order.subject', translate),
      template: 'purchase-order',
      attachments: [{ filename, content: pdf, contentType: 'application/pdf' }],
      context: {
        detail: note && this.i18n.t('mail.purchase_order.note', translate),
        home_url: `${this.configService.get<string>('NEXT_URL')}/${lang}`,
        i18nLang: lang,
        intro: this.i18n.t('mail.purchase_order.intro', translate),
        productName: PRODUCT_NAME,
        salutation: this.i18n.t('mail.purchase_order.salutation', translate),
        title: this.i18n.t('mail.purchase_order.title', options),
      },
    });
  }

  public async sendMaintenanceDigest({
    recipient: { email, lang },
    organizationName,
    path,
    overdue,
    dueToday,
    dueSoon,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    path: string;
    overdue: MaintenanceDueLine[];
    dueToday: MaintenanceDueLine[];
    dueSoon: MaintenanceDueLine[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const dateFormat = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      timeZone: PLATFORM_TIMEZONE,
    });
    const translate = {
      args: {
        count: overdue.length + dueToday.length + dueSoon.length,
        days: MAINTENANCE_REMINDER_DAYS,
        organizationName,
        productName,
      },
      lang,
    };
    const groups = (
      [
        ['mail.maintenance_digest.overdue', overdue],
        ['mail.maintenance_digest.due_today', dueToday],
        ['mail.maintenance_digest.due_soon', dueSoon],
      ] as const
    ).flatMap(([heading, lines]) =>
      lines.length
        ? [
            {
              heading: this.i18n.t(heading, {
                args: { count: lines.length, days: MAINTENANCE_REMINDER_DAYS },
                lang,
              }),
              items: lines.map((line) =>
                servingsReached(line)
                  ? this.i18n.t('mail.maintenance_digest.item_servings', {
                      args: {
                        equipment: line.equipmentName,
                        task: line.name,
                        servings: line.servingsSinceLast,
                        interval: line.intervalServings,
                      },
                      lang,
                    })
                  : this.i18n.t('mail.maintenance_digest.item', {
                      args: {
                        equipment: line.equipmentName,
                        task: line.name,
                        date: dateFormat.format(line.dueAt!),
                      },
                      lang,
                    }),
              ),
            },
          ]
        : [],
    );

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.maintenance_digest.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.maintenance_digest.action', options),
        groups,
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.maintenance_digest.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.maintenance_digest.salutation',
          translate,
        ),
        title: this.i18n.t('mail.maintenance_digest.title', options),
        trouble_hint: this.i18n.t(
          'mail.maintenance_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendSupplierBillDigest({
    recipient: { email, lang },
    organizationName,
    currency,
    path,
    overdue,
    dueSoon,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    currency: string;
    path: string;
    overdue: SupplierBillDueLine[];
    dueSoon: SupplierBillDueLine[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const money = currencyFormat(lang, currency);
    const dateFormat = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    });
    const translate = {
      args: {
        count: overdue.length + dueSoon.length,
        days: SUPPLIER_BILL_REMINDER_DAYS,
        organizationName,
        productName,
      },
      lang,
    };
    const groups = (
      [
        ['mail.supplier_bill_digest.overdue', overdue],
        ['mail.supplier_bill_digest.due_soon', dueSoon],
      ] as const
    ).flatMap(([heading, lines]) =>
      lines.length
        ? [
            {
              heading: this.i18n.t(heading, {
                args: {
                  count: lines.length,
                  days: SUPPLIER_BILL_REMINDER_DAYS,
                },
                lang,
              }),
              items: lines.map(
                ({ dueOn, invoiceNumber, supplierName, totalAmount }) =>
                  this.i18n.t(
                    invoiceNumber
                      ? 'mail.supplier_bill_digest.item_invoice'
                      : 'mail.supplier_bill_digest.item',
                    {
                      args: {
                        supplier: supplierName,
                        amount: money.format(Number(totalAmount)),
                        date: dateFormat.format(new Date(dueOn)),
                        invoice: invoiceNumber,
                      },
                      lang,
                    },
                  ),
              ),
            },
          ]
        : [],
    );

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.supplier_bill_digest.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.supplier_bill_digest.action', options),
        groups,
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.supplier_bill_digest.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.supplier_bill_digest.salutation',
          translate,
        ),
        title: this.i18n.t('mail.supplier_bill_digest.title', options),
        trouble_hint: this.i18n.t(
          'mail.supplier_bill_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendFoodHygieneDigest({
    recipient: { email, lang },
    organizationName,
    path,
    count,
    missedYears,
    ...due
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    path: string;
    count: number;
    healthCheckInvalid: FoodHygieneLine[];
    healthCheckExpiring: FoodHygieneLine[];
    hygieneTrainingInvalid: FoodHygieneLine[];
    hygieneTrainingExpiring: FoodHygieneLine[];
    missedYears: (FoodHygieneLine & HygieneTrainingMissedYear)[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: {
        count,
        days: FOOD_HYGIENE_NOTICE_DAYS,
        organizationName,
        productName,
      },
      lang,
    };
    const dateFormat = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    });
    const groups = (
      [
        [
          'mail.food_hygiene_digest.health_check_invalid',
          due.healthCheckInvalid,
        ],
        [
          'mail.food_hygiene_digest.health_check_expiring',
          due.healthCheckExpiring,
        ],
        [
          'mail.food_hygiene_digest.hygiene_training_invalid',
          due.hygieneTrainingInvalid,
        ],
        [
          'mail.food_hygiene_digest.hygiene_training_expiring',
          due.hygieneTrainingExpiring,
        ],
      ] as const
    ).flatMap(([heading, lines]) =>
      lines.length
        ? [
            {
              heading: this.i18n.t(heading, {
                args: { count: lines.length, days: FOOD_HYGIENE_NOTICE_DAYS },
                lang,
              }),
              items: lines.map((line) =>
                this.i18n.t('mail.food_hygiene_digest.item', {
                  args: { name: line.name, email: line.email },
                  lang,
                }),
              ),
            },
          ]
        : [],
    );
    if (missedYears.length)
      groups.push({
        heading: this.i18n.t('mail.food_hygiene_digest.missed_years', options),
        items: missedYears.map((line) =>
          this.i18n.t('mail.food_hygiene_digest.missed_year', {
            args: {
              name: line.name,
              email: line.email,
              period: dateFormat.formatRange(
                new Date(line.from),
                new Date(line.to),
              ),
              hours: line.minutes / 60,
            },
            lang,
          }),
        ),
      });

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.food_hygiene_digest.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.food_hygiene_digest.action', options),
        groups,
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.food_hygiene_digest.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.food_hygiene_digest.salutation',
          translate,
        ),
        title: this.i18n.t('mail.food_hygiene_digest.title', options),
        trouble_hint: this.i18n.t(
          'mail.food_hygiene_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendStaffMealLimitReminder({
    recipient: { email, lang },
    organizationName,
    currency,
    path,
    month,
    limit,
    employees,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    currency: string;
    path: string;
    month: Date;
    limit: number;
    employees: { cost: number; name: string; nonDeductible: number }[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const money = currencyFormat(lang, currency);
    const translate = {
      args: {
        count: employees.length,
        limit: money.format(limit),
        month: new Intl.DateTimeFormat(lang, {
          year: 'numeric',
          month: 'long',
          timeZone: PLATFORM_TIMEZONE,
        }).format(month),
        organizationName,
        productName,
      },
      lang,
    };

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.staff_meal_limit_reminder.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.staff_meal_limit_reminder.action', options),
        groups: [
          {
            heading: this.i18n.t(
              'mail.staff_meal_limit_reminder.employees',
              options,
            ),
            items: employees.map(({ cost, name, nonDeductible }) =>
              this.i18n.t('mail.staff_meal_limit_reminder.item', {
                args: {
                  cost: money.format(cost),
                  excess: money.format(nonDeductible),
                  name,
                },
                lang,
              }),
            ),
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.staff_meal_limit_reminder.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.staff_meal_limit_reminder.salutation',
          translate,
        ),
        title: this.i18n.t('mail.staff_meal_limit_reminder.title', options),
        trouble_hint: this.i18n.t(
          'mail.staff_meal_limit_reminder.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendPartnerUsageAlert({
    recipient: { email, lang },
    organizationName,
    path,
    date,
    codes,
  }: {
    recipient: { email: string; lang: Language };
    // null = 全品牌的用量
    organizationName: string | null;
    path: string;
    date: Date;
    codes: {
      average: number;
      code: string;
      partnerName: string;
      uses: number;
    }[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
    const translate = {
      args: {
        date: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          timeZone: PLATFORM_TIMEZONE,
        }).format(date),
        organizationName: organizationName ?? productName,
        productName,
      },
      lang,
    };

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.partner_usage_alert.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.partner_usage_alert.action', options),
        groups: [
          {
            heading: this.i18n.t('mail.partner_usage_alert.codes', options),
            items: codes.map(({ average, code, partnerName, uses }) =>
              this.i18n.t('mail.partner_usage_alert.item', {
                args: {
                  average: number.format(average),
                  code,
                  partnerName,
                  uses: number.format(uses),
                },
                lang,
              }),
            ),
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.partner_usage_alert.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.partner_usage_alert.salutation',
          translate,
        ),
        title: this.i18n.t('mail.partner_usage_alert.title', options),
        trouble_hint: this.i18n.t(
          'mail.partner_usage_alert.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendSelfRefundAlert({
    recipient: { email, lang },
    currency,
    customers,
    kind,
    total,
  }: {
    recipient: { email: string; lang: Language };
    currency: string;
    customers: {
      amount: number;
      contact: string;
      name: string;
      refunds: number;
    }[];
    kind: SelfRefundKind;
    total: number;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${SELF_REFUND_ALERT_PATHS[kind]}`;
    const options = { lang };
    const translate = { args: { productName, total }, lang };

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t(`mail.${kind}_self_refund_alert.subject`, translate),
      template: 'digest',
      context: {
        action: this.i18n.t(`mail.${kind}_self_refund_alert.action`, options),
        groups: [
          {
            heading: this.i18n.t(
              `mail.${kind}_self_refund_alert.customers`,
              options,
            ),
            items: customers.map(({ amount, ...customer }) =>
              this.i18n.t(`mail.${kind}_self_refund_alert.item`, {
                args: {
                  ...customer,
                  amount: currencyFormat(lang, currency).format(amount),
                },
                lang,
              }),
            ),
          },
        ],
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(`mail.${kind}_self_refund_alert.intro`, translate),
        productName,
        salutation: this.i18n.t(
          `mail.${kind}_self_refund_alert.salutation`,
          translate,
        ),
        title: this.i18n.t(`mail.${kind}_self_refund_alert.title`, options),
        trouble_hint: this.i18n.t(
          `mail.${kind}_self_refund_alert.trouble_hint`,
          options,
        ),
        url,
      },
    });
  }

  public async sendInvoiceFilingReminder({
    closedInSystem,
    recipient: { email, lang },
    organizationName,
    currency,
    path,
    deadline,
    report,
  }: {
    closedInSystem: boolean;
    recipient: { email: string; lang: Language };
    organizationName: string;
    currency: string;
    path: string;
    deadline: Date;
    report: InvoicePeriodReportResponseDto;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}${path}`;
    const options = { lang };
    const money = currencyFormat(lang, currency);
    const translate = {
      args: {
        deadline: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          timeZone: PLATFORM_TIMEZONE,
        }).format(deadline),
        organizationName,
        period: new Intl.DateTimeFormat(lang, {
          year: 'numeric',
          month: 'long',
          timeZone: PLATFORM_TIMEZONE,
        }).formatRange(report.since, new Date(report.until.getTime() - 1)),
        productName,
      },
      lang,
    };
    const totals = (
      key: 'issued' | 'voided' | 'allowances',
      { count, amount }: { count: number; amount: number },
    ) =>
      this.i18n.t(`mail.invoice_filing_reminder.${key}`, {
        args: { count, amount: money.format(amount) },
        lang,
      });
    const { anomalies } = report;

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.invoice_filing_reminder.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.invoice_filing_reminder.action', options),
        groups: [
          {
            heading: this.i18n.t(
              'mail.invoice_filing_reminder.summary',
              options,
            ),
            items: [
              totals('issued', report.issued),
              totals('voided', report.voided),
              totals('allowances', report.allowances),
              this.i18n.t('mail.invoice_filing_reminder.net', {
                args: {
                  amount: money.format(report.net.amount),
                  tax: money.format(report.net.tax),
                },
                lang,
              }),
              ...(report.issued.count ||
              report.allowances.count ||
              anomalies.length
                ? []
                : [
                    this.i18n.t(
                      'mail.invoice_filing_reminder.no_sales',
                      options,
                    ),
                  ]),
              ...(closedInSystem
                ? [
                    this.i18n.t(
                      'mail.invoice_filing_reminder.closed_store',
                      translate,
                    ),
                  ]
                : []),
            ],
          },
          ...(anomalies.length
            ? [
                {
                  heading: this.i18n.t(
                    'mail.invoice_filing_reminder.anomalies',
                    { args: { count: anomalies.length }, lang },
                  ),
                  items: [
                    ...anomalies
                      .slice(0, INVOICE_ANOMALY_LINE_LIMIT)
                      .map(({ confirmationNumber, orderNumber, kind }) =>
                        this.i18n.t(
                          'mail.invoice_filing_reminder.anomaly_item',
                          {
                            args: {
                              orderNumber: confirmationNumber ?? orderNumber,
                              kind: this.i18n.t(
                                `mail.invoice_filing_reminder.anomaly_kinds.${kind}`,
                                options,
                              ),
                            },
                            lang,
                          },
                        ),
                      ),
                    ...(anomalies.length > INVOICE_ANOMALY_LINE_LIMIT
                      ? [
                          this.i18n.t('mail.invoice_filing_reminder.more', {
                            args: {
                              count:
                                anomalies.length - INVOICE_ANOMALY_LINE_LIMIT,
                            },
                            lang,
                          }),
                        ]
                      : []),
                  ],
                },
              ]
            : []),
        ],
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.invoice_filing_reminder.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.invoice_filing_reminder.salutation',
          translate,
        ),
        title: this.i18n.t('mail.invoice_filing_reminder.title', options),
        trouble_hint: this.i18n.t(
          'mail.invoice_filing_reminder.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendDailySalesDigest({
    recipient: { email, lang },
    organizationName,
    currency,
    date,
    path,
    current,
    previous,
    peakHour,
    pointAdjustments,
    lowReviews,
    reviewsPath,
    refundedOrders,
    topItems,
  }: {
    recipient: { email: string; lang: Language };
    organizationName: string;
    currency: string;
    date: Date;
    path: string;
    current: { orders: number; revenue: number };
    previous: { orders: number; revenue: number };
    peakHour: { hour: number; orders: number };
    pointAdjustments: PointAdjustmentLine[];
    lowReviews: LowReviewLine[];
    reviewsPath: string;
    refundedOrders: number;
    topItems: { name: string; sold: number }[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const adminUrl = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}`;
    const url = `${adminUrl}${path}`;
    const options = { lang };
    const money = new Intl.NumberFormat(lang, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    });
    const args = {
      average: money.format(
        current.orders ? current.revenue / current.orders : 0,
      ),
      date: new Intl.DateTimeFormat(lang, {
        dateStyle: 'medium',
        timeZone: PLATFORM_TIMEZONE,
      }).format(date),
      orders: current.orders,
      organizationName,
      peakHour: hourRange(peakHour.hour),
      peakOrders: peakHour.orders,
      previousOrders: previous.orders,
      previousRevenue: money.format(previous.revenue),
      productName,
      refundedOrders,
      revenue: money.format(current.revenue),
    };
    const translate = { args, lang };
    const groups: { heading: string; url?: string; items: string[] }[] = [
      {
        heading: this.i18n.t('mail.daily_sales_digest.overview', options),
        items: (
          [
            'mail.daily_sales_digest.revenue',
            'mail.daily_sales_digest.orders',
            'mail.daily_sales_digest.average',
            'mail.daily_sales_digest.peak_hour',
            'mail.daily_sales_digest.refunds',
          ] as const
        )
          .filter((key) => {
            if (key === 'mail.daily_sales_digest.average')
              return current.orders > 0;

            return (
              key !== 'mail.daily_sales_digest.peak_hour' || peakHour.orders > 0
            );
          })
          .map((key) => this.i18n.t(key, translate)),
      },
    ];
    if (topItems.length)
      groups.push({
        heading: this.i18n.t('mail.daily_sales_digest.top_items', options),
        items: topItems.map(({ name, sold }) =>
          this.i18n.t('mail.daily_sales_digest.item', {
            args: { name, sold },
            lang,
          }),
        ),
      });
    if (pointAdjustments.length) {
      const signed = new Intl.NumberFormat(lang, { signDisplay: 'always' });
      groups.push({
        heading: this.i18n.t('mail.daily_sales_digest.point_adjustments', {
          args: {
            count: pointAdjustments.length,
            total: signed.format(
              pointAdjustments.reduce((sum, { points }) => sum + points, 0),
            ),
          },
          lang,
        }),
        items: pointAdjustments.map((adjustment) =>
          this.pointAdjustmentLine(lang, signed, adjustment),
        ),
      });
    }
    if (lowReviews.length)
      groups.push({
        heading: this.i18n.t('mail.daily_sales_digest.low_reviews', {
          args: { count: lowReviews.length },
          lang,
        }),
        url: `${adminUrl}${reviewsPath}`,
        items: this.lowReviewLines(lang, lowReviews),
      });

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.daily_sales_digest.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.daily_sales_digest.action', options),
        groups,
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.daily_sales_digest.intro', translate),
        productName,
        salutation: this.i18n.t(
          'mail.daily_sales_digest.salutation',
          translate,
        ),
        title: this.i18n.t('mail.daily_sales_digest.title', options),
        trouble_hint: this.i18n.t(
          'mail.daily_sales_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendPlatformDailyDigest({
    recipient: { email, lang },
    date,
    path,
    sweptImages,
    payrollData,
    stores,
  }: {
    recipient: { email: string; lang: Language };
    date: Date;
    path: string;
    sweptImages: number;
    payrollData: { issues: PayrollDataIssue[]; path: string };
    stores: {
      organizationName: string;
      currency: string;
      path: string;
      sales: {
        current: { orders: number; revenue: number };
        previous: { orders: number; revenue: number };
        peakHour: { hour: number; orders: number };
        refundedOrders: number;
        topItems: { name: string; sold: number }[];
      } | null;
      pointAdjustments: PointAdjustmentLine[];
      lowReviews: LowReviewLine[];
      reviewsPath: string;
      lowStock: (LowStockLine & { supplierName: string | null })[];
      expiringToday: ExpiryLine[];
      expired: ExpiryLine[];
    }[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const adminUrl = `${this.configService.get<string>('NEXT_ADMIN_URL')}/${lang}`;
    const url = `${adminUrl}${path}`;
    const options = { lang };
    const signed = new Intl.NumberFormat(lang, { signDisplay: 'always' });
    const quantity = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
    const list = new Intl.ListFormat(lang);
    const translate = {
      args: {
        count: stores.length,
        date: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          timeZone: PLATFORM_TIMEZONE,
        }).format(date),
        productName,
      },
      lang,
    };

    await this.sendOrThrow({
      to: email,
      subject: this.i18n.t('mail.platform_daily_digest.subject', translate),
      template: 'digest',
      context: {
        action: this.i18n.t('mail.platform_daily_digest.action', options),
        groups: stores
          .map(
            ({
              organizationName,
              currency,
              path: storePath,
              sales,
              pointAdjustments,
              lowReviews,
              reviewsPath,
              lowStock,
              ...expiry
            }): { heading: string; url?: string; items: DigestItem[] } => {
              const money = new Intl.NumberFormat(lang, {
                style: 'currency',
                currency,
                maximumFractionDigits: 0,
              });
              const salesArgs = sales && {
                average: money.format(
                  sales.current.orders
                    ? sales.current.revenue / sales.current.orders
                    : 0,
                ),
                orders: sales.current.orders,
                peakHour: hourRange(sales.peakHour.hour),
                peakOrders: sales.peakHour.orders,
                previousOrders: sales.previous.orders,
                previousRevenue: money.format(sales.previous.revenue),
                refundedOrders: sales.refundedOrders,
                revenue: money.format(sales.current.revenue),
                topItems: sales.topItems.length
                  ? list.format(
                      sales.topItems.map(({ name, sold }) =>
                        this.i18n.t('mail.platform_daily_digest.item', {
                          args: { name, sold },
                          lang,
                        }),
                      ),
                    )
                  : null,
              };
              const args = {
                adjustments: pointAdjustments.length,
                lowStock: lowStock.length,
                points: signed.format(
                  pointAdjustments.reduce((sum, { points }) => sum + points, 0),
                ),
              };
              return {
                heading: organizationName,
                url: `${adminUrl}${storePath}`,
                items: [
                  ...(salesArgs
                    ? [
                        this.i18n.t('mail.daily_sales_digest.revenue', {
                          args: salesArgs,
                          lang,
                        }),
                        this.i18n.t('mail.daily_sales_digest.orders', {
                          args: salesArgs,
                          lang,
                        }),
                        ...(salesArgs.orders
                          ? [
                              this.i18n.t('mail.daily_sales_digest.average', {
                                args: salesArgs,
                                lang,
                              }),
                            ]
                          : []),
                        ...(salesArgs.peakOrders
                          ? [
                              this.i18n.t('mail.daily_sales_digest.peak_hour', {
                                args: salesArgs,
                                lang,
                              }),
                            ]
                          : []),
                        this.i18n.t('mail.platform_daily_digest.refunds', {
                          args: salesArgs,
                          lang,
                        }),
                        ...(salesArgs.topItems
                          ? [
                              this.i18n.t(
                                'mail.platform_daily_digest.top_items',
                                { args: { items: salesArgs.topItems }, lang },
                              ),
                            ]
                          : []),
                      ]
                    : [
                        this.i18n.t(
                          'mail.platform_daily_digest.sales_unavailable',
                          options,
                        ),
                      ]),
                  ...(pointAdjustments.length
                    ? [
                        this.i18n.t(
                          'mail.platform_daily_digest.point_adjustments',
                          { args, lang },
                        ),
                        ...pointAdjustments.map((adjustment) =>
                          this.pointAdjustmentLine(lang, signed, adjustment),
                        ),
                      ]
                    : []),
                  ...(lowReviews.length
                    ? [
                        {
                          text: this.i18n.t(
                            'mail.platform_daily_digest.low_reviews',
                            { args: { count: lowReviews.length }, lang },
                          ),
                          url: `${adminUrl}${reviewsPath}`,
                        },
                        ...this.lowReviewLines(lang, lowReviews),
                      ]
                    : []),
                  ...(lowStock.length
                    ? [
                        this.i18n.t('mail.platform_daily_digest.low_stock', {
                          args,
                          lang,
                        }),
                        ...lowStock.map(({ supplierName, ...ingredient }) =>
                          this.i18n.t(
                            'mail.platform_daily_digest.low_stock_item',
                            {
                              args: {
                                item: this.lowStockLine(
                                  lang,
                                  quantity,
                                  ingredient,
                                ),
                                supplier:
                                  supplierName ??
                                  this.i18n.t(
                                    'mail.low_stock_digest.no_supplier',
                                    options,
                                  ),
                              },
                              lang,
                            },
                          ),
                        ),
                      ]
                    : []),
                  ...this.expiryGroups(
                    lang,
                    quantity,
                    {
                      expiringToday:
                        'mail.platform_daily_digest.expiring_today',
                      expired: 'mail.platform_daily_digest.expired',
                    },
                    expiry,
                  ).flat(),
                ],
              };
            },
          )
          .concat(
            sweptImages
              ? {
                  heading: this.i18n.t(
                    'mail.platform_daily_digest.image_storage',
                    options,
                  ),
                  items: [
                    this.i18n.t('mail.platform_daily_digest.swept_images', {
                      args: { count: sweptImages },
                      lang,
                    }),
                  ],
                }
              : [],
            payrollData.issues.length
              ? {
                  heading: this.i18n.t(
                    'mail.platform_daily_digest.payroll_data',
                    options,
                  ),
                  url: `${adminUrl}${payrollData.path}`,
                  items: payrollData.issues.flatMap(
                    (issue): DigestItem | DigestItem[] => {
                      switch (issue.kind) {
                        case 'rulesUnchecked':
                          return this.i18n.t(
                            'mail.platform_daily_digest.payroll_rules_unchecked',
                            options,
                          );
                        case 'minimumWageUnconfirmed':
                          return this.i18n.t(
                            'mail.platform_daily_digest.minimum_wage_unconfirmed',
                            {
                              args: { periods: list.format(issue.periods) },
                              lang,
                            },
                          );
                        case 'holidaysMissing':
                          return this.i18n.t(
                            'mail.platform_daily_digest.holidays_missing',
                            { args: { years: list.format(issue.years) }, lang },
                          );
                        case 'yearlyItemsOutdated':
                          return issue.items.map((item) => ({
                            text: this.i18n.t(
                              `mail.platform_daily_digest.yearly_payroll_items.${item}`,
                              { args: { year: issue.year }, lang },
                            ),
                            url: YEARLY_PAYROLL_ITEM_URLS[item],
                          }));
                      }
                    },
                  ),
                }
              : [],
          ),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          stores.length
            ? 'mail.platform_daily_digest.intro'
            : 'mail.platform_daily_digest.intro_no_stores',
          translate,
        ),
        productName,
        salutation: this.i18n.t(
          'mail.platform_daily_digest.salutation',
          translate,
        ),
        title: this.i18n.t('mail.platform_daily_digest.title', options),
        trouble_hint: this.i18n.t(
          'mail.platform_daily_digest.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  private lowStockLine(
    lang: Language,
    quantity: Intl.NumberFormat,
    { name, inventoryLevel, lowStockThreshold, unitCode }: LowStockLine,
  ): string {
    const unit = this.i18n.t(`mail.low_stock_digest.units.${unitCode}`, {
      lang,
    });
    return this.i18n.t('mail.low_stock_digest.item', {
      args: {
        level: quantity.format(Number(inventoryLevel)),
        name,
        shortage: quantity.format(
          Number(lowStockThreshold) - Number(inventoryLevel),
        ),
        threshold: quantity.format(Number(lowStockThreshold)),
        unit,
      },
      lang,
    });
  }

  private expiryGroups(
    lang: Language,
    quantity: Intl.NumberFormat,
    headings: Record<
      (typeof EXPIRY_GROUPS)[number],
      | 'mail.low_stock_digest.expiring_today'
      | 'mail.low_stock_digest.expired'
      | 'mail.platform_daily_digest.expiring_today'
      | 'mail.platform_daily_digest.expired'
    >,
    lines: Record<(typeof EXPIRY_GROUPS)[number], ExpiryLine[]>,
  ): string[][] {
    return EXPIRY_GROUPS.flatMap((key) =>
      lines[key].length
        ? [
            [
              this.i18n.t(headings[key], {
                args: { count: lines[key].length },
                lang,
              }),
              ...lines[key].map(({ name, quantity: amount, unitCode }) =>
                this.i18n.t('mail.low_stock_digest.expiry_item', {
                  args: {
                    name,
                    quantity: quantity.format(amount),
                    unit: this.i18n.t(
                      `mail.low_stock_digest.units.${unitCode}`,
                      { lang },
                    ),
                  },
                  lang,
                }),
              ),
            ],
          ]
        : [],
    );
  }

  private lowReviewLines(lang: Language, reviews: LowReviewLine[]): string[] {
    const hidden = reviews.length - LOW_REVIEW_LINE_LIMIT;
    return [
      ...reviews
        .slice(0, LOW_REVIEW_LINE_LIMIT)
        .map((review) => this.lowReviewLine(lang, review)),
      ...(hidden > 0
        ? [
            this.i18n.t('mail.daily_sales_digest.low_reviews_more', {
              args: { count: hidden },
              lang,
            }),
          ]
        : []),
    ];
  }

  private lowReviewLine(
    lang: Language,
    { orderNumber, rating, comment }: LowReviewLine,
  ): string {
    return comment
      ? this.i18n.t('mail.daily_sales_digest.low_review', {
          args: {
            orderNumber,
            rating,
            comment: truncateGraphemes(
              comment,
              LOW_REVIEW_COMMENT_MAX_GRAPHEMES,
            ),
          },
          lang,
        })
      : this.i18n.t('mail.daily_sales_digest.low_review_no_comment', {
          args: { orderNumber, rating },
          lang,
        });
  }

  private pointAdjustmentLine(
    lang: Language,
    signed: Intl.NumberFormat,
    { adjuster, member, points, reason }: PointAdjustmentLine,
  ): string {
    return this.i18n.t('mail.daily_sales_digest.point_adjustment', {
      args: {
        adjuster: adjuster ?? '—',
        member,
        points: signed.format(points),
        reason: reason ?? '',
      },
      lang,
    });
  }

  public async sendWaitlistNotification({
    email,
    holdUntil,
    kind,
    lang,
    note,
    organizationName,
    partySize,
    path,
    ticketNumber,
  }: {
    email: string;
    holdUntil: Date | null;
    kind: 'joined' | 'asked' | 'called' | 'cancelled';
    lang: Language;
    note?: string | null;
    organizationName: string;
    partySize: number;
    path: string;
    ticketNumber: string;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: {
        holdUntil:
          holdUntil &&
          new Intl.DateTimeFormat(lang, {
            hour: '2-digit',
            hourCycle: 'h23',
            minute: '2-digit',
            timeZone: PLATFORM_TIMEZONE,
          }).format(holdUntil),
        note,
        organizationName,
        partySize,
        productName,
        ticketNumber,
      },
      lang,
    };

    await this.send({
      to: email,
      subject: this.i18n.t(
        `mail.waitlist_notification.${kind}.subject`,
        translate,
      ),
      template: 'waitlist-notification',
      context: {
        action: this.i18n.t(
          `mail.waitlist_notification.${kind}.action`,
          options,
        ),
        detail:
          kind === 'cancelled' && !note
            ? null
            : this.i18n.t(
                `mail.waitlist_notification.${kind}.detail`,
                translate,
              ),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          `mail.waitlist_notification.${kind}.intro`,
          translate,
        ),
        productName,
        salutation: this.i18n.t(
          'mail.waitlist_notification.salutation',
          translate,
        ),
        title: this.i18n.t(
          `mail.waitlist_notification.${kind}.title`,
          translate,
        ),
        trouble_hint: this.i18n.t(
          'mail.waitlist_notification.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendReservationNotification({
    cancelReason,
    email,
    endAt,
    heldUntil,
    kind,
    lang: recipientLang,
    organizationName,
    partySize,
    path,
    penalty,
    startAt,
    storeNote,
    tableNumbers,
  }: {
    cancelReason: ReservationCancelReason | null;
    email: string;
    endAt: Date;
    heldUntil: Date;
    kind:
      | 'booked'
      | 'cancelled'
      | 'noShow'
      | 'noShowCorrected'
      | 'reminded'
      | 'rescheduled';
    lang: Language;
    organizationName: string;
    partySize: number;
    path: string;
    penalty: {
      points: number;
      score: number;
      suspendedUntil: Date | null;
    } | null;
    startAt: Date;
    storeNote: string | null;
    tableNumbers: number[];
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang);
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}${path}`;
    const number = new Intl.NumberFormat(lang);
    const time = new Intl.DateTimeFormat(lang, {
      hour: '2-digit',
      hourCycle: 'h23',
      minute: '2-digit',
      timeZone: PLATFORM_TIMEZONE,
    });
    const dateTime = new Intl.DateTimeFormat(lang, {
      day: 'numeric',
      hour: '2-digit',
      hourCycle: 'h23',
      minute: '2-digit',
      month: 'long',
      timeZone: PLATFORM_TIMEZONE,
      weekday: 'short',
      year: 'numeric',
    });
    const translate = {
      args: {
        heldUntil: time.format(heldUntil),
        note: storeNote,
        organizationName,
        partySize,
        points: penalty && number.format(penalty.points),
        productName,
        score: penalty && number.format(penalty.score),
        suspendedUntil:
          penalty?.suspendedUntil && dateTime.format(penalty.suspendedUntil),
        time: time.format(startAt),
      },
      lang,
    };
    const upcoming =
      kind === 'booked' || kind === 'reminded' || kind === 'rescheduled';
    const penaltyNotes: I18nPath[] =
      kind === 'noShowCorrected'
        ? [
            'mail.reservation_notification.penalty.removed',
            penalty?.suspendedUntil
              ? 'mail.reservation_notification.penalty.suspended'
              : 'mail.reservation_notification.penalty.available',
          ]
        : [
            'mail.reservation_notification.penalty.counted',
            penalty?.suspendedUntil
              ? 'mail.reservation_notification.penalty.suspended'
              : 'mail.reservation_notification.penalty.rules',
          ];
    const notes: I18nPath[] = upcoming
      ? [
          'mail.reservation_notification.notes.hold',
          'mail.reservation_notification.notes.check_in',
          partySize >= GROUP_PARTY_SIZE
            ? 'mail.reservation_notification.notes.dining_group'
            : 'mail.reservation_notification.notes.dining_single',
          'mail.reservation_notification.notes.changes',
        ]
      : [
          ...(storeNote
            ? (['mail.reservation_notification.notes.store'] as const)
            : []),
          ...(penalty ? penaltyNotes : []),
        ];

    await this.send({
      to: email,
      subject: this.i18n.t(
        `mail.reservation_notification.${kind}.subject`,
        translate,
      ),
      template: 'reservation-notification',
      context: {
        action: this.i18n.t(
          `mail.reservation_notification.${kind}.action`,
          translate,
        ),
        details: [
          {
            label: this.i18n.t(
              'mail.reservation_notification.details.time',
              translate,
            ),
            value: dateTime.formatRange(
              startAt,
              partySize >= GROUP_PARTY_SIZE ? endAt : startAt,
            ),
          },
          {
            label: this.i18n.t(
              'mail.reservation_notification.details.party_size',
              translate,
            ),
            value: this.i18n.t(
              'mail.reservation_notification.details.party_size_value',
              translate,
            ),
          },
          ...(upcoming
            ? [
                {
                  label: this.i18n.t(
                    'mail.reservation_notification.details.tables',
                    translate,
                  ),
                  value: tableNumbers.join('＋'),
                },
              ]
            : []),
        ],
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          kind === 'cancelled'
            ? `mail.reservation_notification.cancelled.intro.${cancelReason ?? 'staff'}`
            : `mail.reservation_notification.${kind}.intro`,
          translate,
        ),
        notes: notes.map((note) => this.i18n.t(note, translate)),
        productName,
        salutation: this.i18n.t(
          'mail.reservation_notification.salutation',
          translate,
        ),
        title: this.i18n.t(
          `mail.reservation_notification.${kind}.title`,
          translate,
        ),
        trouble_hint: this.i18n.t(
          'mail.reservation_notification.trouble_hint',
          translate,
        ),
        url,
      },
    });
  }

  public async sendOrderStoreClosed({
    amount,
    awaitingOnlinePayment,
    currency,
    email,
    lang: recipientLang,
    note,
    orderNumber,
    organizationName,
    pickupTime,
  }: {
    amount: string;
    awaitingOnlinePayment: boolean;
    currency: string;
    email: string;
    lang: Language | null;
    note: string | null;
    orderNumber: string;
    organizationName: string;
    pickupTime: Date;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const template = 'order-refund-notice';
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}`;
    const options = { lang };
    const refunded = Number(amount) > 0;
    const translate = {
      args: {
        amount: new Intl.NumberFormat(lang, {
          currency,
          maximumFractionDigits: 0,
          style: 'currency',
        }).format(Number(amount)),
        note,
        orderNumber,
        organizationName,
        pickupTime: new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          hourCycle: 'h23',
          timeStyle: 'short',
          timeZone: PLATFORM_TIMEZONE,
        }).format(pickupTime),
        productName,
      },
      lang,
    };

    await this.send({
      to: email,
      subject: this.i18n.t(
        refunded
          ? 'mail.order_store_closed.subject'
          : 'mail.order_cancelled.subject',
        translate,
      ),
      template,
      context: {
        action: this.i18n.t('mail.order_store_closed.action', options),
        detail: [
          awaitingOnlinePayment &&
            this.i18n.t('mail.order_cancelled.payment_hint', options),
          note && this.i18n.t('mail.order_store_closed.note', translate),
        ]
          .filter(Boolean)
          .join(lang === 'en' || lang === 'ko' ? ' ' : ''),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          refunded
            ? 'mail.order_store_closed.intro'
            : 'mail.order_store_closed.intro_no_refund',
          translate,
        ),
        productName,
        refund_hint: this.i18n.t(
          refunded
            ? 'mail.order_store_closed.refund_hint'
            : 'mail.order_cancelled.reorder_hint',
          options,
        ),
        salutation: this.i18n.t(
          'mail.order_store_closed.salutation',
          translate,
        ),
        title: this.i18n.t(
          refunded
            ? 'mail.order_store_closed.title'
            : 'mail.order_cancelled.title',
          options,
        ),
        trouble_hint: this.i18n.t(
          'mail.order_store_closed.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendOrderCancelled({
    awaitingOnlinePayment,
    email,
    isPrepaidPurchase,
    lang: recipientLang,
    orderNumber,
    organizationName,
    path,
  }: {
    awaitingOnlinePayment: boolean;
    email: string;
    isPrepaidPurchase: boolean;
    lang: Language | null;
    orderNumber: string;
    organizationName: string;
    path: string;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: { orderNumber, organizationName, productName },
      lang,
    };

    await this.send({
      to: email,
      subject: this.i18n.t('mail.order_cancelled.subject', translate),
      template: 'order-refund-notice',
      context: {
        action: this.i18n.t('mail.order_cancelled.action', options),
        detail:
          awaitingOnlinePayment &&
          this.i18n.t('mail.order_cancelled.payment_hint', options),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          isPrepaidPurchase
            ? 'mail.order_cancelled.intro_prepaid'
            : 'mail.order_cancelled.intro',
          translate,
        ),
        productName,
        refund_hint: this.i18n.t(
          isPrepaidPurchase
            ? 'mail.order_cancelled.reorder_hint_prepaid'
            : 'mail.order_cancelled.reorder_hint',
          options,
        ),
        salutation: this.i18n.t('mail.order_cancelled.salutation', translate),
        title: this.i18n.t('mail.order_cancelled.title', options),
        trouble_hint: this.i18n.t('mail.order_cancelled.trouble_hint', options),
        url,
      },
    });
  }

  public async sendOrderPaymentRefund({
    amount,
    currency,
    email,
    kind,
    lang: recipientLang,
    orderNumber,
    organizationName,
    path,
    paymentMethod,
    reason,
  }: {
    amount: string;
    currency: string;
    email: string;
    kind: 'refunded' | 'refunding';
    lang: Language | null;
    orderNumber: string;
    organizationName: string;
    path: string;
    paymentMethod: PaymentMethod;
    reason: EcpayAttemptRefundReason;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: {
        amount: currencyFormat(lang, currency).format(Number(amount)),
        orderNumber,
        organizationName,
        paymentMethod: this.i18n.t(
          `common.reports.paymentMethods.${paymentMethod}`,
          options,
        ),
        productName,
      },
      lang,
    };

    await this.send({
      to: email,
      subject: this.i18n.t(
        `mail.order_payment_refund.${kind}.subject`,
        translate,
      ),
      template: 'order-refund-notice',
      context: {
        action: this.i18n.t('mail.order_payment_refund.action', options),
        detail: this.i18n.t(
          `mail.order_payment_refund.reasons.${reason}`,
          options,
        ),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t(
          `mail.order_payment_refund.${kind}.intro`,
          translate,
        ),
        productName,
        refund_hint: this.i18n.t(
          `mail.order_payment_refund.${kind}.hint`,
          options,
        ),
        salutation: this.i18n.t(
          'mail.order_payment_refund.salutation',
          translate,
        ),
        title: this.i18n.t(`mail.order_payment_refund.${kind}.title`, options),
        trouble_hint: this.i18n.t(
          'mail.order_payment_refund.trouble_hint',
          options,
        ),
        url,
      },
    });
  }

  public async sendOrderRefund({
    amount,
    currency,
    email,
    lang: recipientLang,
    orderNumber,
    organizationName,
    path,
    paymentMethod,
    prepaidChannel = null,
    scope,
  }: {
    amount: string;
    currency: string;
    email: string;
    lang: Language | null;
    orderNumber: string;
    organizationName: string;
    path: string;
    paymentMethod: PaymentMethod;
    // 退預購券時款項是銀行退或門市退，和付款方式無關
    prepaidChannel?: RefundChannel | null;
    scope: RefundScope;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: {
        amount: currencyFormat(lang, currency).format(Number(amount)),
        orderNumber,
        organizationName,
        paymentMethod: this.i18n.t(
          `common.reports.paymentMethods.${paymentMethod}`,
          options,
        ),
        productName,
      },
      lang,
    };
    const channel =
      paymentMethod === 'Cash' ? 'cash' : getRefundChannel(paymentMethod);

    await this.send({
      to: email,
      subject: this.i18n.t('mail.order_refund.subject', translate),
      template: 'order-refund-notice',
      context: {
        action: this.i18n.t('mail.order_refund.action', options),
        detail: prepaidChannel
          ? [
              this.i18n.t(`mail.order_refund.prepaid.scopes.${scope}`, options),
              this.i18n.t('mail.order_refund.prepaid.gift_hint', options),
            ].join(lang === 'en' || lang === 'ko' ? ' ' : '')
          : this.i18n.t(`mail.order_refund.scopes.${scope}`, options),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.order_refund.intro', translate),
        productName,
        refund_hint: this.i18n.t(
          prepaidChannel
            ? `mail.order_refund.prepaid.channels.${prepaidChannel}`
            : `mail.order_refund.channels.${channel}`,
          translate,
        ),
        salutation: this.i18n.t('mail.order_refund.salutation', translate),
        title: this.i18n.t('mail.order_refund.title', options),
        trouble_hint: this.i18n.t('mail.order_refund.trouble_hint', options),
        url,
      },
    });
  }

  public async sendOrderReviewReply({
    email,
    lang: recipientLang,
    orderNumber,
    organizationName,
    path,
    reply,
  }: {
    email: string;
    lang: Language | null;
    orderNumber: string;
    organizationName: string;
    path: string;
    reply: string;
  }): Promise<void> {
    const productName = PRODUCT_NAME;
    const lang = this.languageFor(recipientLang ?? undefined);
    const url = `${this.configService.get<string>('NEXT_URL')}/${lang}${path}`;
    const options = { lang };
    const translate = {
      args: { orderNumber, organizationName, productName },
      lang,
    };

    await this.send({
      to: email,
      subject: this.i18n.t('mail.order_review_reply.subject', translate),
      template: 'order-review-reply',
      context: {
        action: this.i18n.t('mail.order_review_reply.action', options),
        home_url: url,
        i18nLang: lang,
        intro: this.i18n.t('mail.order_review_reply.intro', translate),
        productName,
        reply,
        salutation: this.i18n.t(
          'mail.order_review_reply.salutation',
          translate,
        ),
        title: this.i18n.t('mail.order_review_reply.title', options),
        trouble_hint: this.i18n.t(
          'mail.order_review_reply.trouble_hint',
          options,
        ),
        url,
      },
    });
  }
}
