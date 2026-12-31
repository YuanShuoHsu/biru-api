import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import {
  and,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { TICKET_CRON_ENABLED } from '../common/constants/cron.js';
import { catalogItem } from '../db/schema/catalog.js';
import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import { order, orderItem } from '../db/schema/orders.js';
import {
  prepaidPlan,
  prepaidPurchase,
  prepaidTicket,
} from '../db/schema/prepaid-plans.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  EcpayTicketService,
  type TicketOrder,
} from '../ecpay/services/ecpay-ticket.service.js';
import {
  EcpayRejectedError,
  QUERY_INTERVAL_MS,
  sleep,
} from '../ecpay/utils/ecpay.js';
import {
  ORDER_PAID_EVENT,
  type OrderPaidEvent,
} from '../events/order-paid.event.js';

const BATCH_SIZE = 20;
const MINUTE_MS = 60 * 1000;
// 綠界約 5 分鐘內發行完；超過就放慢查詢，也才重送被拒絕或查不到的發行
const ISSUE_GRACE_MS = 10 * MINUTE_MS;
const SLOW_CHECK_INTERVAL_MS = 30 * MINUTE_MS;
const ISSUE_OVERDUE_MS = 60 * MINUTE_MS;

// 送出過發行但還沒有結果的不算，否則會退了款又拿到券
export const ISSUE_STOPPED: SQL = and(
  isNull(prepaidPurchase.issuedAt),
  isNull(prepaidPurchase.issueRequestedAt),
  isNotNull(prepaidPurchase.issueError),
)!;

export const isIssueOverdue = (now: number): SQL =>
  and(
    isNull(prepaidPurchase.issuedAt),
    isNull(prepaidPurchase.refundId),
    or(ISSUE_STOPPED, lt(order.paymentDate, new Date(now - ISSUE_OVERDUE_MS))),
  )!;

const toDate = (value: string | null): string | null => {
  const [, year, month, day] =
    /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/.exec(value ?? '') ?? [];

  return year ? `${year}-${month}-${day}` : null;
};

@Injectable()
export class PrepaidTicketIssueService {
  private readonly logger = new Logger(PrepaidTicketIssueService.name);
  private running = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayTicketService: EcpayTicketService,
  ) {}

  @OnEvent(ORDER_PAID_EVENT, { async: true })
  async handleOrderPaid({ orderId }: OrderPaidEvent): Promise<void> {
    await this.syncQuietly(orderId);
  }

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !TICKET_CRON_ENABLED })
  async syncUnissued(): Promise<void> {
    if (this.running || !this.ecpayTicketService.isAvailable) return;

    this.running = true;
    try {
      const now = Date.now();
      const candidates = await this.db
        .select({ orderId: prepaidPurchase.orderId })
        .from(prepaidPurchase)
        .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
        .where(
          and(
            isNull(prepaidPurchase.issuedAt),
            isNull(prepaidPurchase.refundId),
            isNotNull(order.paymentDate),
            or(
              isNull(prepaidPurchase.issueCheckedAt),
              gte(
                prepaidPurchase.issueRequestedAt,
                new Date(now - ISSUE_GRACE_MS),
              ),
              lt(
                prepaidPurchase.issueCheckedAt,
                new Date(now - SLOW_CHECK_INTERVAL_MS),
              ),
            ),
          ),
        )
        .orderBy(sql`${prepaidPurchase.issueCheckedAt} asc nulls first`)
        .limit(BATCH_SIZE);

      for (const [index, { orderId }] of candidates.entries()) {
        if (index > 0) await sleep(QUERY_INTERVAL_MS);

        await this.syncQuietly(orderId);
      }
    } finally {
      this.running = false;
    }
  }

  private async syncQuietly(orderId: string): Promise<void> {
    try {
      await this.sync(orderId);
    } catch (error) {
      this.logger.error(`預購券發行失敗，稍後重試：訂單 ${orderId}`, error);
    }
  }

  // 綠界的通知只當作重新查詢的訊號，狀態一律以查詢結果為準
  async syncByMerchantTradeNo(merchantTradeNo: string): Promise<boolean> {
    const [found] = await this.db
      .select({ orderId: prepaidPurchase.orderId })
      .from(prepaidPurchase)
      .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
      .where(eq(order.merchantTradeNo, merchantTradeNo));
    if (!found) return false;

    await this.sync(found.orderId);

    return true;
  }

  async sync(orderId: string): Promise<void> {
    const [found] = await this.db
      .select({
        issueRequestedAt: prepaidPurchase.issueRequestedAt,
        itemName: catalogItem.name,
        merchantTradeNo: order.merchantTradeNo,
        paidQuantity: orderItem.orderQuantity,
        unitPrice: orderItem.unitPrice,
      })
      .from(prepaidPurchase)
      .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
      .innerJoin(orderItem, eq(orderItem.orderId, order.id))
      .innerJoin(prepaidPlan, eq(prepaidPlan.id, order.prepaidPlanId))
      .innerJoin(catalogItem, eq(catalogItem.id, prepaidPlan.catalogItemId))
      .where(
        and(eq(prepaidPurchase.orderId, orderId), isNotNull(order.paymentDate)),
      );
    if (!found) return;

    const { issueRequestedAt, merchantTradeNo } = found;
    if (!merchantTradeNo)
      throw new Error(`Prepaid order ${orderId} has no merchant trade number`);

    if (!issueRequestedAt) {
      await this.requestIssue(orderId, merchantTradeNo, {
        name:
          found.itemName[DEFAULT_LANGUAGE] ||
          Object.values(found.itemName).find(Boolean) ||
          '',
        price: Number(found.unitPrice),
        count: found.paidQuantity,
      });

      return;
    }

    await this.applyIssueResult(orderId, merchantTradeNo, found.paidQuantity, {
      reissue: issueRequestedAt.getTime() < Date.now() - ISSUE_GRACE_MS,
    });
  }

  private async applyIssueResult(
    orderId: string,
    merchantTradeNo: string,
    paidQuantity: number,
    { reissue, rejection }: { reissue: boolean; rejection?: string },
  ): Promise<void> {
    const result = await this.ecpayTicketService
      .findOrder(merchantTradeNo)
      .catch((error: unknown) => {
        if (error instanceof EcpayRejectedError) return error;
        throw error;
      });

    if (result instanceof EcpayRejectedError || result.status === 'failed') {
      await this.recordFailure(
        orderId,
        (result instanceof EcpayRejectedError
          ? (rejection ?? result.message)
          : (result.remark ?? rejection)) || '綠界發行失敗',
        reissue,
      );

      return;
    }

    if (result.status === 'processing') {
      await this.db
        .update(prepaidPurchase)
        .set({ issueCheckedAt: new Date() })
        .where(eq(prepaidPurchase.orderId, orderId));

      return;
    }

    await this.saveTickets(orderId, paidQuantity, result);
  }

  private async requestIssue(
    orderId: string,
    merchantTradeNo: string,
    ticket: { name: string; price: number; count: number },
  ): Promise<void> {
    const now = new Date();
    const [claimed] = await this.db
      .update(prepaidPurchase)
      .set({ issueCheckedAt: now, issueRequestedAt: now })
      .where(
        and(
          eq(prepaidPurchase.orderId, orderId),
          isNull(prepaidPurchase.issueRequestedAt),
          isNull(prepaidPurchase.refundId),
        ),
      )
      .returning({ orderId: prepaidPurchase.orderId });
    if (!claimed) return;

    try {
      await this.ecpayTicketService.issue(merchantTradeNo, [ticket]);
    } catch (error) {
      // 其他錯誤不知道綠界收到了沒，保留送出時間，下次先查詢
      if (!(error instanceof EcpayRejectedError)) throw error;

      this.logger.warn(
        `綠界拒絕發行預購券，改查詢發行結果：訂單 ${orderId}（${error.message}）`,
      );
      // 之前送出的那次可能其實已發行，重送才因訂單編號重複被拒絕
      await this.applyIssueResult(orderId, merchantTradeNo, ticket.count, {
        reissue: true,
        rejection: error.message,
      });
    }
  }

  private async recordFailure(
    orderId: string,
    message: string,
    reissue: boolean,
  ): Promise<void> {
    this.logger.error(`綠界未發行預購券：訂單 ${orderId}（${message}）`);

    await this.db
      .update(prepaidPurchase)
      .set({
        issueCheckedAt: new Date(),
        issueError: message,
        ...(reissue && { issueRequestedAt: null }),
      })
      .where(
        and(
          eq(prepaidPurchase.orderId, orderId),
          isNull(prepaidPurchase.issuedAt),
        ),
      );
  }

  private async saveTickets(
    orderId: string,
    paidQuantity: number,
    { escrowExpiredDate, tickets }: TicketOrder,
  ): Promise<void> {
    if (tickets.length !== paidQuantity)
      throw new Error(
        `Prepaid order ${orderId} expected ${paidQuantity} tickets but got ${tickets.length}`,
      );

    await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          giftQuantity: prepaidPurchase.giftQuantity,
          issuedAt: prepaidPurchase.issuedAt,
          setQuantity: prepaidPurchase.setQuantity,
        })
        .from(prepaidPurchase)
        .where(eq(prepaidPurchase.orderId, orderId))
        .for('update');
      if (!locked) return;

      const now = new Date();
      await tx
        .update(prepaidPurchase)
        .set({
          escrowExpiresOn: toDate(escrowExpiredDate),
          issueCheckedAt: now,
          issueError: null,
          issuedAt: locked.issuedAt ?? now,
        })
        .where(eq(prepaidPurchase.orderId, orderId));

      if (!locked.issuedAt) {
        const { giftQuantity, setQuantity } = locked;
        const setNumberOf = (index: number, quantity: number) =>
          Math.floor((index * setQuantity) / quantity) + 1;

        await tx.insert(prepaidTicket).values([
          ...tickets.map(({ status, ticketNo, writeOffNo }, index) => ({
            id: randomUUID(),
            orderId,
            setNumber: setNumberOf(index, paidQuantity),
            status,
            ticketNo,
            type: 'paid' as const,
            writeOffNo,
          })),
          ...Array.from({ length: giftQuantity }, (_, index) => ({
            id: randomUUID(),
            orderId,
            setNumber: setNumberOf(index, giftQuantity),
            type: 'gift' as const,
          })),
        ]);

        return;
      }

      for (const { status, ticketNo } of tickets)
        await tx
          .update(prepaidTicket)
          .set({ status })
          .where(
            and(
              eq(prepaidTicket.orderId, orderId),
              eq(prepaidTicket.ticketNo, ticketNo),
              ne(prepaidTicket.status, status),
              // 綠界的狀態可能隔天才更新，不能把剛退的券改回未使用
              status === 'unused'
                ? isNull(prepaidTicket.refundRequestedAt)
                : undefined,
            ),
          );
    });
  }
}
