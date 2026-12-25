import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { eq } from 'drizzle-orm';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import {
  openingCalendar,
  specialHoursOn,
} from '../common/utils/opening-hours.js';
import { findSpecialHours } from '../common/utils/organizations.js';
import { order } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';
import {
  REFUND_SETTLED_EVENT,
  type RefundSettledEvent,
} from '../events/refund-settled.event.js';
import { MailsService } from '../mails/mails.service.js';
import { pickupHoursError } from '../orders/pickup-hours.js';

@Injectable()
export class SpecialHoursNotificationsService {
  private readonly logger = new Logger(SpecialHoursNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  @OnEvent(REFUND_SETTLED_EVENT, { async: true })
  async onRefundSettled({
    reasonCode,
    refundId,
  }: RefundSettledEvent): Promise<void> {
    if (reasonCode !== 'storeClosed') return;

    try {
      const settled = await this.db.query.refund.findFirst({
        where: eq(refund.id, refundId),
        columns: { amount: true, orderId: true },
      });
      if (settled) await this.notify(settled.orderId, settled.amount);
    } catch (error) {
      this.logger.error(`退款 ${refundId} 的門市公休通知寄送失敗`, error);
    }
  }

  @OnEvent(ORDER_STATUS_UPDATED_EVENT, { async: true })
  async onStatusUpdated({
    cancelReason,
    orderId,
  }: OrderStatusUpdatedEvent): Promise<void> {
    if (cancelReason !== 'storeClosed') return;

    try {
      await this.notify(orderId, '0');
    } catch (error) {
      this.logger.error(`訂單 ${orderId} 的門市公休通知寄送失敗`, error);
    }
  }

  private async notify(orderId: string, amount: string): Promise<void> {
    const found = await this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      columns: {
        customer: true,
        locale: true,
        orderNumber: true,
        paymentDate: true,
        paymentMethod: true,
        pickupTime: true,
        sellerId: true,
      },
      with: {
        seller: { columns: { currency: true, name: true, openingHours: true } },
        user: { columns: { lang: true } },
      },
    });
    const email = found?.customer.email;
    if (!email || !found.pickupTime) return;

    const {
      locale,
      orderNumber,
      paymentDate,
      paymentMethod,
      pickupTime,
      seller,
      sellerId,
      user,
    } = found;
    const dates = [pickupTime, new Date(pickupTime.getTime() - DAY_MS)];
    const specialHours = await findSpecialHours(
      this.db,
      sellerId,
      dates[1],
      dates[0],
    );
    const isClosedWith = (rows: typeof specialHours) =>
      !!pickupHoursError(
        openingCalendar(seller.openingHours, rows),
        pickupTime,
      );
    const [onPickupDay, onPreviousDay] = dates.map((date) =>
      specialHoursOn(specialHours, platformDateString(date)),
    );
    const closure = isClosedWith(onPickupDay)
      ? onPickupDay
      : !isClosedWith([]) && isClosedWith(onPreviousDay)
        ? onPreviousDay
        : [];

    await this.mails.sendOrderStoreClosed({
      amount,
      awaitingOnlinePayment: !paymentDate && paymentMethod !== 'Cash',
      currency: seller.currency,
      email,
      lang: user?.lang ?? locale,
      note: closure.find(({ note }) => note)?.note ?? null,
      orderNumber,
      organizationName: seller.name,
      pickupTime,
    });
  }
}
