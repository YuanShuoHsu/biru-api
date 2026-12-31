import { and, eq, inArray, isNull } from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import { PRODUCT_NAME } from '../../common/constants/product.js';
import { ecpayPaymentAttempt } from '../../db/schema/ecpay-payment-attempts.js';
import { order } from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import {
  ORDER_UPDATED_EVENT,
  type OrderUpdatedEvent,
} from '../../events/order-updated.event.js';
import { MailsService } from '../../mails/mails.service.js';
import { orderCompletePath } from '../../orders/order-complete-path.js';

type NoticeKind = 'refunded' | 'refunding';

@Injectable()
export class EcpayPaymentRefundNotificationsService {
  private readonly logger = new Logger(
    EcpayPaymentRefundNotificationsService.name,
  );

  private running = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly mails: MailsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !CRON_ENABLED })
  async notifyCustomers(): Promise<void> {
    if (this.running) return;

    this.running = true;
    try {
      const now = new Date();
      await this.notify('refunding', await this.claimRefunding(now));
      await this.notify('refunded', await this.claimRefunded(now));
    } catch (error) {
      this.logger.error('通知顧客付款退回失敗', error);
    } finally {
      this.running = false;
    }
  }

  private claimRefunding(now: Date) {
    return this.db
      .update(ecpayPaymentAttempt)
      .set({ refundNotifiedAt: now })
      .where(
        and(
          inArray(ecpayPaymentAttempt.refundStatus, [
            'pending',
            'manual',
            'failed',
          ]),
          isNull(ecpayPaymentAttempt.refundNotifiedAt),
        ),
      )
      .returning({ merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo });
  }

  private claimRefunded(now: Date) {
    return this.db
      .update(ecpayPaymentAttempt)
      .set({ refundCompletedNotifiedAt: now })
      .where(
        and(
          eq(ecpayPaymentAttempt.refundStatus, 'refunded'),
          isNull(ecpayPaymentAttempt.refundCompletedNotifiedAt),
        ),
      )
      .returning({ merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo });
  }

  private async notify(
    kind: NoticeKind,
    claimed: { merchantTradeNo: string }[],
  ): Promise<void> {
    if (!claimed.length) return;

    const notices = await this.db
      .select({
        amount: ecpayPaymentAttempt.paidAmount,
        currency: organization.currency,
        customer: order.customer,
        locale: order.locale,
        mode: order.mode,
        orderId: order.id,
        orderNumber: order.orderNumber,
        organizationId: organization.id,
        organizationName: organization.name,
        organizationSlug: organization.slug,
        paymentMethod: order.paymentMethod,
        prepaidPlanId: order.prepaidPlanId,
        reason: ecpayPaymentAttempt.refundReason,
        userLang: user.lang,
      })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .leftJoin(user, eq(user.id, order.userId))
      .where(
        inArray(
          ecpayPaymentAttempt.merchantTradeNo,
          claimed.map(({ merchantTradeNo }) => merchantTradeNo),
        ),
      );

    for (const {
      amount,
      customer,
      locale,
      mode,
      orderId,
      organizationId,
      organizationName,
      organizationSlug,
      prepaidPlanId,
      reason,
      userLang,
      ...notice
    } of notices) {
      this.eventEmitter.emit(ORDER_UPDATED_EVENT, {
        orderId,
        organizationId,
      } satisfies OrderUpdatedEvent);

      if (!customer.email || !amount || !reason) continue;

      try {
        await this.mails.sendOrderPaymentRefund({
          ...notice,
          amount,
          email: customer.email,
          kind,
          lang: userLang ?? locale,
          organizationName: prepaidPlanId ? PRODUCT_NAME : organizationName,
          path: orderCompletePath({
            mode,
            orderId,
            organizationSlug,
            prepaidPlanId,
          }),
          reason,
        });
      } catch (error) {
        this.logger.error(`訂單 ${orderId} 的付款退回通知寄送失敗`, error);
      }
    }
  }
}
