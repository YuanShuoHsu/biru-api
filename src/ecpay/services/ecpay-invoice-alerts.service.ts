import { and, count, eq, inArray, isNotNull, lt, ne, or } from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  platformDayNumber,
  toPlatformTime,
} from '../../common/constants/timezone.js';
import { invoice } from '../../db/schema/invoices.js';
import { order } from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import {
  INVOICE_ISSUE_FAILED_EVENT,
  type InvoiceIssueFailedEvent,
} from '../../events/invoice-issue-failed.event.js';
import { MailsService } from '../../mails/mails.service.js';
import { isCountedOrder } from '../../orders/counted-orders.js';
import { NotificationsService } from '../../push/notifications.service.js';

import type { InvoiceMerchantInUse } from './ecpay-invoice-merchant.service.js';

import {
  type AlertRecipient,
  findAlertRecipients,
  findPlatformRecipients,
} from '../utils/alert-recipients.js';

const HOUR_MS = 60 * 60 * 1000;
const ALERT_INTERVAL_MS = HOUR_MS;
const ALERT_PUSH_TTL_SECONDS = 24 * 60 * 60;
const REMINDER_HOUR = 9;
const ISSUING_GRACE_MS = 10 * 60 * 1000;

const reminderDay = (date: Date): number =>
  platformDayNumber(date.getTime() - REMINDER_HOUR * HOUR_MS);

export type InvoiceIssueAlert = {
  merchantMissing: boolean;
  orderNumber: string;
  organizationName: string;
  rejection: string | null;
  unissued: number;
};

export type InvoiceNumberRangeIssue = {
  kind: 'exhausted' | 'low' | 'nextTermMissing' | 'syncFailed';
  period: string;
  reason: string | null;
  remaining: number;
};

export type InvoiceNumberRangeAlert = InvoiceNumberRangeIssue & {
  organizationName: string;
};

const ORGANIZATIONS_PAGE = '/organizations';

@Injectable()
export class EcpayInvoiceAlertsService {
  private readonly logger = new Logger(EcpayInvoiceAlertsService.name);

  private readonly lastAlertedAt = new Map<string, number>();
  private readonly numberRangeAlertedOn = new Map<string, number>();

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
  ) {}

  @OnEvent(INVOICE_ISSUE_FAILED_EVENT, { async: true })
  async onIssueFailed(event: InvoiceIssueFailedEvent): Promise<void> {
    try {
      await this.alertIssueFailed(event, new Date());
    } catch (error) {
      this.logger.error(`通知訂單 ${event.orderId} 的發票未開立失敗`, error);
    }
  }

  async alertNumberRange(
    {
      credentials: { merchantId },
      storeMerchantId,
      stores,
    }: InvoiceMerchantInUse,
    issue: InvoiceNumberRangeIssue,
    now: Date,
  ): Promise<void> {
    const today = platformDayNumber(now.getTime());
    if (toPlatformTime(now).getUTCHours() < REMINDER_HOUR) return;
    const key = `${merchantId}:${issue.kind}`;
    if (this.numberRangeAlertedOn.get(key) === today) return;

    try {
      this.numberRangeAlertedOn.set(key, today);
      const organizationName = stores.map(({ name }) => name).join('、');
      await this.notifyEach(
        storeMerchantId === null
          ? await findPlatformRecipients(this.db, now)
          : await findAlertRecipients(
              this.db,
              stores.map(({ id }) => id),
              now,
            ),
        (recipient) =>
          this.notifyNumberRange(
            { ...issue, merchantId, organizationName },
            recipient,
          ),
      );
    } catch (error) {
      this.logger.error(
        `通知特店 ${merchantId} 發票字軌異常（${issue.kind}）失敗`,
        error,
      );
    }
  }

  private async alertIssueFailed(
    {
      merchantMissing,
      orderId,
      previousAttemptAt,
      rejection,
    }: InvoiceIssueFailedEvent,
    now: Date,
  ): Promise<void> {
    if (previousAttemptAt && reminderDay(previousAttemptAt) >= reminderDay(now))
      return;

    const [found] = await this.db
      .select({
        confirmationNumber: order.confirmationNumber,
        orderNumber: order.orderNumber,
        organizationId: organization.id,
        organizationName: organization.name,
        organizationSlug: organization.slug,
      })
      .from(order)
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .innerJoin(invoice, eq(invoice.orderId, order.id))
      .where(
        and(
          eq(order.id, orderId),
          inArray(invoice.status, ['pending', 'issuing']),
        ),
      );
    if (!found) return;

    const { organizationId, organizationName, organizationSlug } = found;
    const lastAlertedAt = this.lastAlertedAt.get(organizationId) ?? 0;
    if (now.getTime() - lastAlertedAt < ALERT_INTERVAL_MS) return;
    this.lastAlertedAt.set(organizationId, now.getTime());

    const orderNumber = found.confirmationNumber ?? found.orderNumber;
    const unissued = await this.countUnissued(organizationId, orderId, now);
    const path = `/orders/list?${new URLSearchParams({
      organization: organizationSlug,
      ...(unissued === 1 && { quickFilterValue: orderNumber }),
    })}`;
    const alert = {
      merchantMissing,
      orderNumber,
      organizationName,
      rejection,
      unissued,
    };

    await this.notifyEach(
      await findAlertRecipients(this.db, [organizationId], now),
      (recipient) =>
        this.notifyIssueFailed(alert, organizationId, path, recipient),
    );
  }

  private async countUnissued(
    organizationId: string,
    orderId: string,
    now: Date,
  ): Promise<number> {
    const [{ unissued }] = await this.db
      .select({ unissued: count() })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .where(
        and(
          eq(order.sellerId, organizationId),
          isNotNull(order.paymentDate),
          isNotNull(invoice.relateNumber),
          or(
            and(
              eq(invoice.status, 'pending'),
              isCountedOrder,
              ne(order.orderStatus, 'OrderReturned'),
            ),
            and(
              eq(invoice.status, 'issuing'),
              or(
                eq(invoice.orderId, orderId),
                lt(
                  invoice.updatedAt,
                  new Date(now.getTime() - ISSUING_GRACE_MS),
                ),
              ),
            ),
          ),
        ),
      );

    return Math.max(unissued, 1);
  }

  private async notifyIssueFailed(
    alert: InvoiceIssueAlert,
    organizationId: string,
    path: string,
    recipient: AlertRecipient,
  ): Promise<void> {
    const pushed = await this.notifications.pushToAdminUsers([recipient.id], {
      title: 'push.staff_invoice_failed.title',
      body: alert.merchantMissing
        ? 'push.staff_invoice_failed.body_merchant_missing'
        : alert.rejection
          ? 'push.staff_invoice_failed.body_rejected'
          : 'push.staff_invoice_failed.body',
      args: {
        orderNumber: alert.orderNumber,
        organizationName: alert.organizationName,
        rejection: alert.rejection ?? '',
        unissued: String(alert.unissued),
      },
      path,
      tag: `invoice-failed:${organizationId}`,
      ttlSeconds: ALERT_PUSH_TTL_SECONDS,
    });
    if (pushed) return;

    await this.mails.sendInvoiceIssueFailed({ alert, path, recipient });
  }

  private async notifyNumberRange(
    { merchantId, ...issue }: InvoiceNumberRangeAlert & { merchantId: string },
    recipient: AlertRecipient,
  ): Promise<void> {
    const pushed = await this.notifications.pushToAdminUsers([recipient.id], {
      title: `push.staff_invoice_numbers.${issue.kind}.title`,
      body: `push.staff_invoice_numbers.${issue.kind}.body`,
      args: {
        organizationName: issue.organizationName,
        period: issue.period,
        remaining: String(issue.remaining),
      },
      path: ORGANIZATIONS_PAGE,
      tag: `invoice-numbers:${merchantId}:${issue.kind}`,
      ttlSeconds: ALERT_PUSH_TTL_SECONDS,
    });
    if (pushed) return;

    await this.mails.sendInvoiceNumberRangeAlert({
      issue,
      path: ORGANIZATIONS_PAGE,
      recipient,
    });
  }

  private async notifyEach(
    recipients: AlertRecipient[],
    notify: (recipient: AlertRecipient) => Promise<void>,
  ): Promise<void> {
    await Promise.all(
      recipients.map((recipient) =>
        notify(recipient).catch((error: unknown) =>
          this.logger.error('發票異常通知寄送失敗', error),
        ),
      ),
    );
  }
}
