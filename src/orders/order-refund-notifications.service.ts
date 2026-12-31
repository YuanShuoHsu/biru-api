import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { eq } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import { PRODUCT_NAME } from '../common/constants/product.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { currencyFormat } from '../common/utils/money.js';
import { refund } from '../db/schema/refunds.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  REFUND_SETTLED_EVENT,
  type RefundSettledEvent,
} from '../events/refund-settled.event.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { MailsService } from '../mails/mails.service.js';
import { NotificationsService } from '../push/notifications.service.js';

import { OrderCancelNotificationsService } from './order-cancel-notifications.service.js';
import { orderCompletePath } from './order-complete-path.js';

const REFUND_PUSH_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class OrderRefundNotificationsService {
  private readonly logger = new Logger(OrderRefundNotificationsService.name);
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly cancelNotifications: OrderCancelNotificationsService,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
    i18n: I18nService<I18nTranslations>,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  @OnEvent(REFUND_SETTLED_EVENT, { async: true })
  async onRefundSettled({
    reasonCode,
    refundId,
  }: RefundSettledEvent): Promise<void> {
    try {
      const settled = await this.db.query.refund.findFirst({
        where: eq(refund.id, refundId),
        columns: { amount: true, channel: true, scope: true },
        with: {
          order: {
            columns: {
              customer: true,
              id: true,
              locale: true,
              mode: true,
              orderNumber: true,
              paymentMethod: true,
              prepaidPlanId: true,
            },
            with: {
              seller: { columns: { currency: true, name: true, slug: true } },
              user: { columns: { lang: true } },
            },
          },
        },
      });
      if (!settled) return;

      const { amount, channel, order, scope } = settled;
      const {
        customer,
        id,
        locale,
        mode,
        orderNumber,
        paymentMethod,
        prepaidPlanId,
      } = order;
      const { currency, name, slug } = order.seller;
      const organizationName = prepaidPlanId ? PRODUCT_NAME : name;
      const { email } = customer;
      // 有 email 的公休退款由 SpecialHoursNotificationsService 寄專屬的信
      if (reasonCode === 'storeClosed' && email) return;

      if (!Number(amount)) {
        if (scope === 'full' && reasonCode !== 'customerSelfCancelled')
          await this.cancelNotifications.notifyCancelled(id);
        return;
      }

      const path = orderCompletePath({
        mode,
        orderId: id,
        organizationSlug: slug,
        prepaidPlanId,
      });

      await this.notifications.notify(
        { orderId: id },
        {
          push: {
            title: 'push.order_refunded.title',
            body: `push.order_refunded.body_${prepaidPlanId ? 'prepaid' : scope}`,
            args: { orderNumber, organizationName },
            localizedArgs: (lang) => ({
              amount: currencyFormat(lang, currency).format(Number(amount)),
              paymentMethod: this.i18n.t(
                `common.reports.paymentMethods.${paymentMethod}`,
                { lang },
              ),
            }),
            path,
            tag: `order-refund:${refundId}`,
            ttlSeconds: REFUND_PUSH_TTL_SECONDS,
          },
          email: email
            ? () =>
                this.mails.sendOrderRefund({
                  amount,
                  currency,
                  email,
                  lang: order.user?.lang ?? locale,
                  orderNumber,
                  organizationName,
                  path,
                  paymentMethod,
                  prepaidChannel: prepaidPlanId ? channel : null,
                  scope,
                })
            : null,
        },
      );
    } catch (error) {
      this.logger.error(`退款 ${refundId} 的顧客通知寄送失敗`, error);
    }
  }
}
