import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { eq } from 'drizzle-orm';

import { PRODUCT_NAME } from '../common/constants/product.js';
import { order } from '../db/schema/orders.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderCancelReason,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';
import { MailsService } from '../mails/mails.service.js';
import { NotificationsService } from '../push/notifications.service.js';

import { orderCompletePath } from './order-complete-path.js';

const CANCEL_PUSH_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class OrderCancelNotificationsService {
  private readonly logger = new Logger(OrderCancelNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
  ) {}

  @OnEvent(ORDER_STATUS_UPDATED_EVENT, { async: true })
  async onStatusUpdated({
    cancelReason,
    orderId,
    orderStatus,
  }: OrderStatusUpdatedEvent): Promise<void> {
    if (orderStatus !== 'OrderCancelled' || cancelReason === 'customer') return;

    try {
      await this.notifyCancelled(orderId, cancelReason);
    } catch (error) {
      this.logger.error(`訂單 ${orderId} 的取消通知寄送失敗`, error);
    }
  }

  async notifyCancelled(
    orderId: string,
    cancelReason?: OrderCancelReason,
  ): Promise<void> {
    const found = await this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      columns: {
        customer: true,
        locale: true,
        mode: true,
        orderNumber: true,
        paymentDate: true,
        paymentExpiredAt: true,
        paymentMethod: true,
        prepaidPlanId: true,
      },
      with: {
        seller: { columns: { name: true, slug: true } },
        user: { columns: { lang: true } },
      },
    });
    if (!found || found.paymentExpiredAt) return;

    const { customer, locale, mode, orderNumber, seller, user } = found;
    const { email } = customer;
    // 有 email 的公休取消由 SpecialHoursNotificationsService 寄專屬的信
    if (cancelReason === 'storeClosed' && email) return;

    const isPrepaidPurchase = !!found.prepaidPlanId;
    const organizationName = isPrepaidPurchase ? PRODUCT_NAME : seller.name;
    const path = orderCompletePath({
      mode,
      orderId,
      organizationSlug: seller.slug,
      prepaidPlanId: found.prepaidPlanId,
    });

    await this.notifications.notify(
      { orderId },
      {
        push: {
          title: 'push.order_cancelled.title',
          body: isPrepaidPurchase
            ? 'push.order_cancelled.body_prepaid'
            : 'push.order_cancelled.body',
          args: { orderNumber, organizationName },
          path,
          tag: `order-cancelled:${orderId}`,
          ttlSeconds: CANCEL_PUSH_TTL_SECONDS,
        },
        email: email
          ? () =>
              this.mails.sendOrderCancelled({
                awaitingOnlinePayment:
                  !found.paymentDate && found.paymentMethod !== 'Cash',
                email,
                isPrepaidPurchase,
                lang: user?.lang ?? locale,
                orderNumber,
                organizationName,
                path,
              })
          : null,
      },
    );
  }
}
