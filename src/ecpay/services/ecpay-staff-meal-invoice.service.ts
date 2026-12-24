import { randomUUID } from 'crypto';

import {
  and,
  asc,
  eq,
  exists,
  gte,
  isNotNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import { activeDeemedSaleInvoiceOf } from '../../common/utils/invoices.js';
import { utcTimestampParam } from '../../common/utils/stats-buckets.js';
import { type Invoice, invoice } from '../../db/schema/invoices.js';
import { order, orderItem } from '../../db/schema/orders.js';
import { refund } from '../../db/schema/refunds.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderStatusUpdatedEvent,
} from '../../events/order-status-updated.event.js';
import {
  REFUND_SETTLED_EVENT,
  type RefundSettledEvent,
} from '../../events/refund-settled.event.js';
import { isConfirmedRefund } from '../../orders/counted-orders.js';
import { deemedSaleOf } from '../../orders/staff-meals.js';

import { QUERY_INTERVAL_MS, sleep, toInvoiceDateText } from '../utils/ecpay.js';
import { earliestVoidableInvoiceDate } from '../utils/refund-plan.js';

import { EcpayInvalidInvoiceService } from './ecpay-invalid-invoice.service.js';
import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

const VOID_REASON = '員工餐取消';

const RETRY_DELAY_MS = 10 * 60 * 1000;

const RETRY_BATCH_SIZE = 20;

// 員工免費餐點退掉或訂單取消後，視為銷售的發票要跟著作廢；只退一部分時照剩下的份數重開
@Injectable()
export class EcpayStaffMealInvoiceService {
  private readonly logger = new Logger(EcpayStaffMealInvoiceService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayInvalidInvoiceService: EcpayInvalidInvoiceService,
    private readonly ecpayOrderInvoiceService: EcpayOrderInvoiceService,
  ) {}

  @OnEvent(REFUND_SETTLED_EVENT, { async: true })
  handleRefundSettled({ orderId }: RefundSettledEvent): Promise<void> {
    return this.settleQuietly(orderId);
  }

  @OnEvent(ORDER_STATUS_UPDATED_EVENT, { async: true })
  async handleOrderStatusUpdated({
    orderId,
    orderStatus,
  }: OrderStatusUpdatedEvent): Promise<void> {
    if (orderStatus === 'OrderCancelled') await this.settleQuietly(orderId);
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async retry(): Promise<void> {
    const candidates = await this.db
      .select({ orderId: invoice.orderId })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .where(
        and(
          isNotNull(invoice.deemedSaleAmount),
          eq(invoice.status, 'issued'),
          gte(
            invoice.invoiceDate,
            utcTimestampParam(earliestVoidableInvoiceDate(new Date())),
          ),
          lt(
            invoice.updatedAt,
            utcTimestampParam(new Date(Date.now() - RETRY_DELAY_MS)),
          ),
          or(
            eq(order.orderStatus, 'OrderCancelled'),
            eq(order.orderStatus, 'OrderReturned'),
            exists(
              this.db
                .select({ id: refund.id })
                .from(refund)
                .where(
                  and(
                    eq(refund.orderId, order.id),
                    isConfirmedRefund,
                    // 重開的發票已扣掉先前退的份數
                    gte(refund.createdAt, invoice.createdAt),
                    exists(
                      this.db
                        .select({ id: orderItem.id })
                        .from(orderItem)
                        .where(
                          and(
                            eq(orderItem.orderId, order.id),
                            isNotNull(orderItem.staffBenefit),
                            sql`${refund.items} @> jsonb_build_array(jsonb_build_object('orderItemId', ${orderItem.id}))`,
                          ),
                        ),
                    ),
                  ),
                ),
            ),
          ),
        ),
      )
      .orderBy(asc(invoice.updatedAt))
      .limit(RETRY_BATCH_SIZE);

    for (const [index, { orderId }] of candidates.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      await this.settleQuietly(orderId);
    }
  }

  private async settleQuietly(orderId: string): Promise<void> {
    try {
      await this.settle(orderId);
    } catch (error) {
      this.logger.error(
        `訂單 ${orderId} 視為銷售的發票未能依退款更正，稍後重試`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async settle(orderId: string): Promise<void> {
    const found = await this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      columns: { orderStatus: true },
      with: { invoices: true, items: true },
    });
    const data = found && activeDeemedSaleInvoiceOf(found.invoices);
    if (!data) return;

    const owed =
      found.orderStatus === 'OrderCancelled' ||
      found.orderStatus === 'OrderReturned'
        ? 0
        : deemedSaleOf(
            found.items,
            await this.db
              .select({ items: refund.items })
              .from(refund)
              .where(and(eq(refund.orderId, orderId), isConfirmedRefund)),
          ).amount;
    if (Number(data.deemedSaleAmount) === owed) return;

    if (data.status === 'pending') {
      await this.db
        .update(invoice)
        .set(
          owed
            ? { deemedSaleAmount: owed.toFixed(2) }
            : {
                status: 'voided',
                voidedAt: new Date(),
                voidReason: VOID_REASON,
              },
        )
        .where(and(eq(invoice.id, data.id), eq(invoice.status, 'pending')));
      return;
    }

    if (data.status !== 'issued' || !data.invoiceNumber || !data.invoiceDate)
      return;

    if (data.invoiceDate < earliestVoidableInvoiceDate(new Date())) {
      this.logger.error(
        `發票 ${data.invoiceNumber} 已過可作廢期間，員工餐退掉的部分需到綠界開折讓`,
      );
      return;
    }

    await this.invalidate({ ...data, invoiceDate: data.invoiceDate });
    await this.db.transaction(async (tx) => {
      const [voided] = await tx
        .update(invoice)
        .set({
          status: 'voided',
          voidedAt: new Date(),
          voidReason: VOID_REASON,
        })
        .where(and(eq(invoice.id, data.id), ne(invoice.status, 'voided')))
        .returning({ id: invoice.id });
      if (!voided || !owed) return;

      await tx.insert(invoice).values({
        id: randomUUID(),
        orderId,
        customerIdentifier: data.customerIdentifier,
        customerName: data.customerName,
        deemedSaleAmount: owed.toFixed(2),
        type: data.type,
      });
    });

    if (owed)
      await this.ecpayOrderInvoiceService.issueQuietly(orderId, {
        isDeemedSale: true,
      });
  }

  private async invalidate(
    data: Invoice & { invoiceDate: Date },
  ): Promise<void> {
    try {
      await this.ecpayInvalidInvoiceService.invalidInvoice({
        InvoiceDate: toInvoiceDateText(data.invoiceDate),
        InvoiceNo: data.invoiceNumber!,
        Reason: VOID_REASON,
      });
    } catch (error) {
      // 綠界可能已作廢，只是沒收到回覆
      if (!(await this.ecpayOrderInvoiceService.isInvalidated(data)))
        throw error;
    }
  }
}
