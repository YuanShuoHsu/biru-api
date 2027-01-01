import { randomUUID } from 'crypto';

import { and, asc, eq, inArray, isNotNull, lt, ne } from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import { activeDeemedSaleInvoiceOf } from '../../common/utils/invoices.js';
import { utcTimestampParam } from '../../common/utils/stats-buckets.js';
import {
  type Invoice,
  invoice,
  type InvoiceAllowance,
  invoiceAllowance,
} from '../../db/schema/invoices.js';
import { order } from '../../db/schema/orders.js';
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
import {
  deemedSaleOf,
  isDeemedSaleOutdated,
} from '../../orders/staff-meals.js';

import {
  EcpayRejectedError,
  fromEcpayDateTime,
  ITEM_WORD,
  QUERY_INTERVAL_MS,
  sleep,
  toGetIssueQuery,
  toInvoiceDateText,
} from '../utils/ecpay.js';
import { earliestVoidableInvoiceDate } from '../utils/refund-plan.js';

import { EcpayAllowanceInvoiceService } from './ecpay-allowance-invoice.service.js';
import { EcpayGetAllowanceListService } from './ecpay-get-allowance-list.service.js';
import { EcpayGetIssueInvoiceService } from './ecpay-get-issue-invoice.service.js';
import { EcpayInvalidInvoiceService } from './ecpay-invalid-invoice.service.js';
import { EcpayInvoiceMerchantService } from './ecpay-invoice-merchant.service.js';
import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

const VOID_REASON = '免費供餐取消';

const RETRY_DELAY_MS = 10 * 60 * 1000;

const RETRY_BATCH_SIZE = 20;

type IssuedInvoice = Invoice & {
  allowances: InvoiceAllowance[];
  invoiceDate: Date;
  invoiceNumber: string;
};

const isStale = () =>
  lt(
    invoice.updatedAt,
    utcTimestampParam(new Date(Date.now() - RETRY_DELAY_MS)),
  );

// 員工免費餐點或合作對象的招待退掉、訂單取消後，視為銷售的發票要跟著作廢；只退一部分時照剩下的份數重開；不能作廢時改開折讓
@Injectable()
export class EcpayStaffMealInvoiceService {
  private readonly logger = new Logger(EcpayStaffMealInvoiceService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayInvalidInvoiceService: EcpayInvalidInvoiceService,
    private readonly ecpayOrderInvoiceService: EcpayOrderInvoiceService,
    private readonly ecpayInvoiceMerchantService: EcpayInvoiceMerchantService,
    private readonly ecpayAllowanceInvoiceService: EcpayAllowanceInvoiceService,
    private readonly ecpayGetIssueInvoiceService: EcpayGetIssueInvoiceService,
    private readonly ecpayGetAllowanceListService: EcpayGetAllowanceListService,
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
      .select({ id: invoice.id, orderId: invoice.orderId })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .where(
        and(
          isNotNull(invoice.deemedSaleAmount),
          inArray(invoice.status, ['pending', 'issued']),
          isStale(),
          isDeemedSaleOutdated(),
        ),
      )
      .orderBy(asc(invoice.updatedAt))
      .limit(RETRY_BATCH_SIZE);

    for (const [index, { id, orderId }] of candidates.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      // 一直失敗的排到最後，下一輪輪到其他發票
      if (await this.claim(id)) await this.settleQuietly(orderId, true);
    }
  }

  // 折讓不像作廢可以重送：退款與排程同時處理會開出兩張，所以以 updatedAt 佔住十分鐘
  private async claim(invoiceId: string): Promise<boolean> {
    const claimed = await this.db
      .update(invoice)
      .set({ updatedAt: new Date() })
      .where(and(eq(invoice.id, invoiceId), isStale()))
      .returning({ id: invoice.id });

    return claimed.length > 0;
  }

  private async settleQuietly(
    orderId: string,
    isClaimed = false,
  ): Promise<void> {
    try {
      await this.settle(orderId, isClaimed);
    } catch (error) {
      this.logger.error(
        `訂單 ${orderId} 視為銷售的發票未能依退款更正，稍後重試`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async settle(orderId: string, isClaimed: boolean): Promise<void> {
    const found = await this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      columns: { orderStatus: true },
      with: { invoices: { with: { allowances: true } }, items: true },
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
    const credited = data.allowances.reduce(
      (sum, { amount }) => sum + Number(amount),
      0,
    );
    if (Number(data.deemedSaleAmount) - credited === owed) return;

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

    const issued: IssuedInvoice = {
      ...data,
      invoiceDate: data.invoiceDate,
      invoiceNumber: data.invoiceNumber,
    };
    const isVoided =
      !data.allowances.length &&
      data.invoiceDate >= earliestVoidableInvoiceDate(new Date()) &&
      (await this.invalidate(issued));

    if (isVoided) await this.replace(issued, owed);
    else if (isClaimed || (await this.claim(data.id)))
      await this.credit(issued, owed);
  }

  private async replace(data: IssuedInvoice, owed: number): Promise<void> {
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
        orderId: data.orderId,
        customerIdentifier: data.customerIdentifier,
        customerName: data.customerName,
        deemedSaleAmount: owed.toFixed(2),
        type: data.type,
      });
    });

    if (owed)
      await this.ecpayOrderInvoiceService.issueQuietly(data.orderId, {
        isDeemedSale: true,
      });
  }

  private async invalidate(data: IssuedInvoice): Promise<boolean> {
    try {
      await this.ecpayInvalidInvoiceService.invalidInvoice(
        await this.ecpayInvoiceMerchantService.get(data.merchantId),
        {
          InvoiceDate: toInvoiceDateText(data.invoiceDate),
          InvoiceNo: data.invoiceNumber,
          Reason: VOID_REASON,
        },
      );

      return true;
    } catch (error) {
      // 綠界可能已作廢，只是沒收到回覆
      if (await this.ecpayOrderInvoiceService.isInvalidated(data)) return true;
      if (!(error instanceof EcpayRejectedError)) throw error;

      this.logger.warn(
        `發票 ${data.invoiceNumber} 作廢失敗，改開折讓：${error.message}`,
      );

      return false;
    }
  }

  private async credit(data: IssuedInvoice, owed: number): Promise<void> {
    const credentials = await this.ecpayInvoiceMerchantService.get(
      data.merchantId,
    );
    const invoiceDate = toInvoiceDateText(data.invoiceDate);
    const current = await this.ecpayGetIssueInvoiceService.getIssue(
      credentials,
      toGetIssueQuery(data)!,
    );
    if (current.IIS_Invalid_Status === '1') {
      await this.replace(data, owed);
      return;
    }

    const recordedNos = new Set(
      data.allowances.map(({ allowanceNo }) => allowanceNo),
    );
    const unrecorded = (
      await this.ecpayGetAllowanceListService.listByInvoice(credentials, {
        invoiceDate,
        invoiceNumber: data.invoiceNumber,
      })
    ).filter(
      (row) =>
        row.IA_Invalid_Status !== '1' && !recordedNos.has(row.IA_Allow_No),
    );
    const remaining = Number(current.IIS_Remain_Allowance_Amt);
    if (!Number.isFinite(remaining))
      throw new Error(`查不到發票 ${data.invoiceNumber} 的折讓額度`);

    if (unrecorded.length)
      await this.db.insert(invoiceAllowance).values(
        unrecorded.map((row) => ({
          id: randomUUID(),
          allowanceNo: row.IA_Allow_No,
          amount: String(row.IA_Total_Tax_Amount),
          invoiceId: data.id,
          issuedAt: fromEcpayDateTime(row.IA_Date),
          remainingAmount: String(remaining),
        })),
      );

    const amount = remaining - owed;
    if (amount <= 0) {
      if (amount < 0)
        this.logger.error(
          `發票 ${data.invoiceNumber} 在綠界的折讓比退掉的部分多 ${-amount} 元`,
        );
      return;
    }

    const result = await this.ecpayAllowanceInvoiceService.allowanceInvoice(
      credentials,
      {
        AllowanceAmount: amount,
        AllowanceNotify: 'N',
        InvoiceDate: invoiceDate,
        InvoiceNo: data.invoiceNumber,
        Items: [
          {
            ItemAmount: amount,
            ItemCount: 1,
            ItemName: VOID_REASON,
            ItemPrice: amount,
            ItemSeq: 1,
            ItemWord: ITEM_WORD,
          },
        ],
        Reason: VOID_REASON,
      },
    );

    await this.db.insert(invoiceAllowance).values({
      id: randomUUID(),
      allowanceNo: result.IA_Allow_No,
      amount: String(amount),
      invoiceId: data.id,
      issuedAt: fromEcpayDateTime(result.IA_Date),
      remainingAmount: String(result.IA_Remain_Allowance_Amt),
    });
  }
}
