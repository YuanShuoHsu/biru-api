import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { eq } from 'drizzle-orm';

import { orderReview } from '../db/schema/order-reviews.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  ORDER_REVIEW_REPLIED_EVENT,
  type OrderReviewRepliedEvent,
} from '../events/order-review-replied.event.js';
import { MailsService } from '../mails/mails.service.js';

import { orderCompletePath } from './order-complete-path.js';

@Injectable()
export class OrderReviewNotificationsService {
  private readonly logger = new Logger(OrderReviewNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  @OnEvent(ORDER_REVIEW_REPLIED_EVENT, { async: true })
  async onReplied({ reviewId }: OrderReviewRepliedEvent): Promise<void> {
    try {
      const review = await this.db.query.orderReview.findFirst({
        where: eq(orderReview.id, reviewId),
        columns: { reply: true },
        with: {
          order: {
            columns: {
              customer: true,
              id: true,
              locale: true,
              mode: true,
              orderNumber: true,
            },
            with: {
              seller: { columns: { name: true, slug: true } },
              user: { columns: { lang: true } },
            },
          },
        },
      });
      const email = review?.order.customer.email;
      if (!email || !review.reply) return;

      const { id, locale, mode, orderNumber, seller, user } = review.order;
      await this.mails.sendOrderReviewReply({
        email,
        lang: user?.lang ?? locale,
        orderNumber,
        organizationName: seller.name,
        path: orderCompletePath({
          mode,
          orderId: id,
          organizationSlug: seller.slug,
        }),
        reply: review.reply,
      });
    } catch (error) {
      this.logger.error(`訂單回饋 ${reviewId} 的回覆通知寄送失敗`, error);
    }
  }
}
