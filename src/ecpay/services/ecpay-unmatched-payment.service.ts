import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { I18nService } from 'nestjs-i18n';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../../common/utils/i18n-literal-args.js';
import { notBanned } from '../../common/utils/users.js';
import {
  ecpayPaymentAttempt,
  type EcpayAttemptRefundReason,
  type EcpayAttemptRefundStatus,
} from '../../db/schema/ecpay-payment-attempts.js';
import { order, type PaymentMethod } from '../../db/schema/orders.js';
import { member, organization } from '../../db/schema/organizations.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import type { Language } from '../../db/schema/enums.js';
import type { I18nTranslations } from '../../generated/i18n.generated.js';
import { MailsService } from '../../mails/mails.service.js';
import { notFoundError } from '../../orders/order-errors.js';
import { NotificationsService } from '../../push/notifications.service.js';

import { conflictError } from '../refund-errors.js';

const ALERT_PUSH_TTL_SECONDS = 24 * 60 * 60;

const AWAITING_OWNER: EcpayAttemptRefundStatus[] = ['manual', 'failed'];

export type UnmatchedPaymentAlert = {
  amount: string | null;
  currency: string;
  merchantTradeNo: string;
  orderNumber: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  paymentMethod: PaymentMethod;
  refundError: string | null;
  refundReason: EcpayAttemptRefundReason | null;
  refundStatus: 'failed' | 'manual';
  tradeNo: string | null;
};

const ordersPath = (slug: string, orderNumber: string) =>
  `/orders/list?${new URLSearchParams({ organization: slug, quickFilterValue: orderNumber }).toString()}`;

@Injectable()
export class EcpayUnmatchedPaymentService {
  private readonly logger = new Logger(EcpayUnmatchedPaymentService.name);

  private running = false;
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
    i18n: I18nService<I18nTranslations>,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async alertOwners(): Promise<void> {
    if (this.running) return;

    this.running = true;
    try {
      await this.alert();
    } catch (error) {
      this.logger.error('通知店長退回款項失敗', error);
    } finally {
      this.running = false;
    }
  }

  async confirmRefunded(
    organizationSlug: string,
    merchantTradeNo: string,
    operatorId: string,
  ): Promise<void> {
    const [found] = await this.db
      .select({ refundStatus: ecpayPaymentAttempt.refundStatus })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
          eq(organization.slug, organizationSlug),
        ),
      );
    if (!found) throw notFoundError('orderNotFound');

    const [closed] = await this.db
      .update(ecpayPaymentAttempt)
      .set({
        refundOperatorId: operatorId,
        refundStatus: 'refunded',
        refundedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
          inArray(ecpayPaymentAttempt.refundStatus, AWAITING_OWNER),
        ),
      )
      .returning({ merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo });
    if (!closed) throw conflictError('paymentNotAwaitingRefund');

    this.logger.warn(
      `收款未認列的款項 ${merchantTradeNo} 已由使用者 ${operatorId} 標記為已退款`,
    );
  }

  private async alert(now = new Date()): Promise<void> {
    const claimed = await this.db
      .update(ecpayPaymentAttempt)
      .set({ refundAlertedAt: now })
      .where(
        and(
          inArray(ecpayPaymentAttempt.refundStatus, AWAITING_OWNER),
          isNull(ecpayPaymentAttempt.refundAlertedAt),
        ),
      )
      .returning({ merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo });
    if (!claimed.length) return;

    const alerts = await this.db
      .select({
        amount: ecpayPaymentAttempt.paidAmount,
        confirmationNumber: order.confirmationNumber,
        currency: organization.currency,
        merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
        orderNumber: order.orderNumber,
        organizationId: organization.id,
        organizationName: organization.name,
        organizationSlug: organization.slug,
        paymentMethod: order.paymentMethod,
        refundError: ecpayPaymentAttempt.refundError,
        refundReason: ecpayPaymentAttempt.refundReason,
        refundStatus: ecpayPaymentAttempt.refundStatus,
        tradeNo: ecpayPaymentAttempt.tradeNo,
      })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        inArray(
          ecpayPaymentAttempt.merchantTradeNo,
          claimed.map(({ merchantTradeNo }) => merchantTradeNo),
        ),
      );

    for (const { confirmationNumber, orderNumber, ...alert } of alerts) {
      if (alert.refundStatus !== 'manual' && alert.refundStatus !== 'failed')
        continue;

      try {
        await this.notify(
          {
            ...alert,
            orderNumber: confirmationNumber ?? orderNumber,
            refundStatus: alert.refundStatus,
          },
          await this.recipients(alert.organizationId, now),
        );
      } catch (error) {
        this.logger.error(
          `通知店長退回款項 ${alert.merchantTradeNo} 失敗`,
          error,
        );
      }
    }
  }

  // 只通知店長（owner）與平台管理員：退款牽涉金流，店員不參與
  private async recipients(organizationId: string, now: Date) {
    return this.db
      .selectDistinct({ email: user.email, id: user.id, lang: user.lang })
      .from(user)
      .leftJoin(
        member,
        and(
          eq(member.userId, user.id),
          eq(member.organizationId, organizationId),
          eq(member.role, 'owner'),
        ),
      )
      .where(
        and(
          or(eq(user.role, 'admin'), eq(member.role, 'owner')),
          notBanned(now),
        ),
      );
  }

  private async notify(
    alert: UnmatchedPaymentAlert,
    recipients: Awaited<ReturnType<typeof this.recipients>>,
  ): Promise<void> {
    const path = ordersPath(alert.organizationSlug, alert.orderNumber);

    await Promise.all(
      recipients.map(async (recipient) => {
        const pushed = await this.notifications.pushToAdminUsers(
          [recipient.id],
          {
            title: 'push.staff_unmatched_payment.title',
            body:
              alert.refundStatus === 'manual'
                ? 'push.staff_unmatched_payment.body_manual'
                : 'push.staff_unmatched_payment.body_failed',
            args: {
              orderNumber: alert.orderNumber,
              organizationName: alert.organizationName,
            },
            localizedArgs: (lang) => this.pushArgs(alert, lang),
            path,
            tag: `unmatched-payment:${alert.merchantTradeNo}`,
            ttlSeconds: ALERT_PUSH_TTL_SECONDS,
          },
        );
        if (pushed) return;

        await this.mails.sendUnmatchedPaymentRefund({
          alert,
          path,
          recipient,
        });
      }),
    );
  }

  private pushArgs(
    { amount, currency, paymentMethod }: UnmatchedPaymentAlert,
    lang: Language,
  ): Record<string, string> {
    return {
      amount: amount
        ? new Intl.NumberFormat(lang, {
            currency,
            style: 'currency',
            trailingZeroDisplay: 'stripIfInteger',
          }).format(Number(amount))
        : '',
      paymentMethod: this.i18n.t(
        `common.reports.paymentMethods.${paymentMethod}`,
        { lang },
      ),
    };
  }
}
