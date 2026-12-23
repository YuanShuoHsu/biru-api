import { randomBytes, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import { CRON_ENABLED } from '../common/constants/cron.js';
import { OWN_CUP_DISCOUNT } from '../common/constants/own-cup.js';
import { platformMidnight } from '../common/constants/timezone.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import { order, orderItem } from '../db/schema/orders.js';
import {
  prepaidTicket,
  type PrepaidTicket,
  type PrepaidTicketStatus,
} from '../db/schema/prepaid-plans.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';
import { EcpayRejectedError } from '../ecpay/utils/ecpay.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';

import { RELEASED_TICKET } from './prepaid-redemptions.js';

const BATCH_SIZE = 50;
const RETRY_INTERVAL_MS = 5 * 60 * 1000;

const OWN_CUP_COUPON_ID = 'own-cup';
const OWN_CUP_COUPON_CODE = `OWNCUP${OWN_CUP_DISCOUNT}`;

type RedeemedTicket = PrepaidTicket & { redemptionItemId: string };

const servedOrderItems = (db: Pick<DrizzleDB, 'select'>) =>
  db
    .select({ id: orderItem.id })
    .from(orderItem)
    .innerJoin(order, eq(order.id, orderItem.orderId))
    .where(
      inArray(order.orderStatus, ['OrderPickupAvailable', 'OrderDelivered']),
    );

@Injectable()
export class PrepaidTicketRedemptionService {
  private readonly logger = new Logger(PrepaidTicketRedemptionService.name);
  private running = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayTicketService: EcpayTicketService,
  ) {}

  @OnEvent(ORDER_STATUS_UPDATED_EVENT, { async: true })
  async handleOrderStatusUpdated({
    orderId,
  }: OrderStatusUpdatedEvent): Promise<void> {
    await this.settle(orderId).catch((error: unknown) =>
      this.logger.error(`預購券核銷失敗，稍後重試：訂單 ${orderId}`, error),
    );
  }

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !CRON_ENABLED })
  async settleUnsettled(): Promise<void> {
    if (this.running) return;

    this.running = true;
    try {
      await this.settle();
    } finally {
      this.running = false;
    }
  }

  async settle(orderId?: string): Promise<void> {
    const candidates = await this.db
      .select({ id: prepaidTicket.id })
      .from(prepaidTicket)
      .where(
        and(
          this.unsettled(),
          orderId
            ? inArray(
                prepaidTicket.redemptionItemId,
                this.db
                  .select({ id: orderItem.id })
                  .from(orderItem)
                  .where(eq(orderItem.orderId, orderId)),
              )
            : undefined,
        ),
      )
      .orderBy(
        sql`${prepaidTicket.settleCheckedAt} asc nulls first`,
        asc(prepaidTicket.id),
      )
      .limit(BATCH_SIZE);

    for (const { id } of candidates) await this.settleTicket(id);
  }

  private unsettled() {
    return and(
      isNotNull(prepaidTicket.redemptionItemId),
      or(
        and(
          isNull(prepaidTicket.reversalRequestedAt),
          isNull(prepaidTicket.redeemedAt),
          inArray(prepaidTicket.redemptionItemId, servedOrderItems(this.db)),
        ),
        and(
          isNotNull(prepaidTicket.reversalRequestedAt),
          sql`NOT EXISTS (SELECT 1 FROM ${prepaidTicket} AS replacement WHERE replacement.replaces_ticket_id = ${prepaidTicket.id})`,
        ),
      ),
      or(
        isNull(prepaidTicket.settleCheckedAt),
        lt(
          prepaidTicket.settleCheckedAt,
          new Date(Date.now() - RETRY_INTERVAL_MS),
        ),
      ),
    );
  }

  // 領到的才處理，多個程序同時跑時同一張券只會送出一次
  private async claim(id: string): Promise<RedeemedTicket | undefined> {
    const now = new Date();
    const [claimed] = await this.db
      .update(prepaidTicket)
      .set({
        settleCheckedAt: now,
        // 取消時靠這個欄位判斷綠界可能已經核銷，要在送出前寫入
        redeemRequestedAt: sql`CASE WHEN ${prepaidTicket.reversalRequestedAt} IS NULL THEN ${now.toISOString()}::timestamp ELSE ${prepaidTicket.redeemRequestedAt} END`,
      })
      .where(and(eq(prepaidTicket.id, id), this.unsettled()))
      .returning();

    return claimed as RedeemedTicket | undefined;
  }

  private async settleTicket(id: string): Promise<void> {
    const ticket = await this.claim(id);
    if (!ticket) return;

    try {
      if (ticket.reversalRequestedAt) await this.reverse(ticket);
      else await this.redeem(ticket);
    } catch (error) {
      this.logger.error(`預購券 ${id} 核銷狀態更新失敗，稍後重試`, error);

      await this.db
        .update(prepaidTicket)
        .set({
          settleError: error instanceof Error ? error.message : String(error),
        })
        .where(eq(prepaidTicket.id, id));
    }
  }

  private async redeem(ticket: RedeemedTicket): Promise<void> {
    const status =
      ticket.type === 'paid'
        ? await this.sendRedemption(ticket)
        : ('redeemed' as const);

    await this.db.transaction(async (tx) => {
      const [redeemed] = await tx
        .update(prepaidTicket)
        .set({
          redeemedAt: new Date(),
          settleCheckedAt: null,
          settleError: null,
          status,
        })
        .where(
          and(
            eq(prepaidTicket.id, ticket.id),
            eq(prepaidTicket.redemptionItemId, ticket.redemptionItemId),
            isNull(prepaidTicket.redeemedAt),
          ),
        )
        .returning({
          ownCupCouponQuantity: prepaidTicket.ownCupCouponQuantity,
          reversalRequestedAt: prepaidTicket.reversalRequestedAt,
        });
      if (!redeemed || redeemed.reversalRequestedAt) return;

      await this.issueOwnCupCoupons(tx, ticket, redeemed.ownCupCouponQuantity);
    });
  }

  private async sendRedemption(
    ticket: PrepaidTicket,
  ): Promise<PrepaidTicketStatus> {
    try {
      await this.ecpayTicketService.redeem(this.writeOffNoOf(ticket));

      return 'redeemed';
    } catch (error) {
      if (!(error instanceof EcpayRejectedError)) throw error;

      // 上次送出後沒收到回覆，綠界會拒絕重複核銷
      const status = await this.findStatus(ticket);
      if (status === 'unused') throw error;
      if (status !== 'redeemed')
        this.logger.error(
          `預購券 ${ticket.id} 的餐點已提供，但綠界上的狀態是 ${status}`,
        );

      return status;
    }
  }

  private async reverse(ticket: RedeemedTicket): Promise<void> {
    const status = (await this.cancelRedemption(ticket))
      ? ('unused' as const)
      : await this.findStatus(ticket);

    if (status === 'redeemed') {
      await this.replace(ticket);
      return;
    }

    await this.db
      .update(prepaidTicket)
      .set({ ...RELEASED_TICKET, status })
      .where(eq(prepaidTicket.id, ticket.id));
  }

  private async cancelRedemption(ticket: PrepaidTicket): Promise<boolean> {
    // 綠界只在核銷當天接受取消
    if (
      !ticket.redeemRequestedAt ||
      ticket.redeemRequestedAt.getTime() < platformMidnight(Date.now())
    )
      return false;

    try {
      await this.ecpayTicketService.cancelRedemption(this.writeOffNoOf(ticket));

      return true;
    } catch (error) {
      if (error instanceof EcpayRejectedError) return false;
      throw error;
    }
  }

  private async replace(ticket: PrepaidTicket): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .insert(prepaidTicket)
        .values({
          id: randomUUID(),
          orderId: ticket.orderId,
          replacesTicketId: ticket.id,
          type: 'replacement',
        })
        .onConflictDoNothing({ target: prepaidTicket.replacesTicketId });
      await tx
        .update(prepaidTicket)
        .set({
          redeemedAt: ticket.redeemedAt ?? ticket.redeemRequestedAt,
          settleCheckedAt: null,
          settleError: null,
          status: 'redeemed',
        })
        .where(eq(prepaidTicket.id, ticket.id));
    });
  }

  private writeOffNoOf({ id, writeOffNo }: PrepaidTicket): string {
    if (!writeOffNo)
      throw new Error(`Prepaid ticket ${id} has no write-off no`);

    return writeOffNo;
  }

  private async findStatus({
    id,
    orderId,
    ticketNo,
  }: PrepaidTicket): Promise<PrepaidTicketStatus> {
    const [purchase] = await this.db
      .select({ merchantTradeNo: order.merchantTradeNo })
      .from(order)
      .where(eq(order.id, orderId));
    if (!purchase?.merchantTradeNo)
      throw new Error(`Prepaid order ${orderId} has no merchant trade number`);

    const { tickets } = await this.ecpayTicketService.findOrder(
      purchase.merchantTradeNo,
    );
    const found = tickets.find((ticket) => ticket.ticketNo === ticketNo);
    if (!found) throw new Error(`Prepaid ticket ${id} was not found at ECPay`);

    return found.status;
  }

  private async issueOwnCupCoupons(
    tx: Pick<DrizzleDB, 'insert' | 'select'>,
    ticket: RedeemedTicket,
    quantity: number,
  ): Promise<void> {
    if (!quantity) return;

    const [redeemer] = await tx
      .select({ userId: order.userId })
      .from(orderItem)
      .innerJoin(order, eq(order.id, orderItem.orderId))
      .where(eq(orderItem.id, ticket.redemptionItemId));
    const userId = redeemer?.userId;
    if (!userId) return;

    await this.ensureOwnCupCoupon(tx);
    await tx.insert(userCoupon).values(
      Array.from({ length: quantity }, () => ({
        id: randomUUID(),
        couponId: OWN_CUP_COUPON_ID,
        source: 'ownCup' as const,
        sourcePrepaidTicketId: ticket.id,
        userId,
      })),
    );
  }

  private async ensureOwnCupCoupon(
    tx: Pick<DrizzleDB, 'insert' | 'select'>,
  ): Promise<void> {
    // 代碼已被後台建立的優惠券用掉時，加上亂碼再試一次
    for (const code of [
      OWN_CUP_COUPON_CODE,
      `${OWN_CUP_COUPON_CODE}-${randomBytes(3).toString('hex').toUpperCase()}`,
    ]) {
      await tx
        .insert(coupon)
        .values({
          id: OWN_CUP_COUPON_ID,
          code,
          discountType: 'fixed',
          discountValue: OWN_CUP_DISCOUNT.toFixed(2),
          issueTrigger: 'ownCup',
        })
        .onConflictDoNothing();

      const [found] = await tx
        .select({ id: coupon.id })
        .from(coupon)
        .where(eq(coupon.id, OWN_CUP_COUPON_ID));
      if (found) return;
    }

    throw new Error('Own-cup coupon could not be created');
  }
}
