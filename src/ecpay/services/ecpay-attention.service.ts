import type {
  EcpayAttentionItemDto,
  EcpayAttentionType,
} from '../dto/ecpay-attention.dto.js';

import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { Inject, Injectable } from '@nestjs/common';

import { ecpayCallbackLog } from '../../db/schema/ecpay-callback-logs.js';
import { ecpayPaymentAttempt } from '../../db/schema/ecpay-payment-attempts.js';
import {
  invoice,
  invoicePrintJob,
  type InvoiceStatus,
} from '../../db/schema/invoices.js';
import { order } from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';
import { prepaidPurchase } from '../../db/schema/prepaid-plans.js';
import { refund } from '../../db/schema/refunds.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import { getOrganizationIdBySlug } from '../../common/utils/organizations.js';
import { isEffectiveOrder } from '../../orders/counted-orders.js';
import { isProblemAwaitingRecheck } from '../../orders/problem-recheck.js';
import { isDeemedSaleOutdated } from '../../orders/staff-meals.js';
import { isIssueOverdue } from '../../prepaid-plans/prepaid-ticket-issue.service.js';

import { isInvoiceContactMissing } from '../utils/invoice-contact.js';

const SETTLE_GRACE_MS = 30 * 60 * 1000;
// 約一天都沒補正成功，系統仍會每天重試
const INVOICE_ATTENTION_ATTEMPTS = 8;
const ISSUE_GRACE_MS = 60 * 60 * 1000;
const CALLBACK_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const LIMIT_PER_TYPE = 50;
const CONTACT_MISSING_DETAIL =
  '訂單沒有電子郵件和電話，補上其中一項後會自動開立';

const INVOICE_ATTENTION_TYPES = {
  issued: 'invoiceNotVoided',
  issuing: 'invoiceStuck',
  pending: 'invoiceOverdue',
} as const satisfies Partial<Record<InvoiceStatus, EcpayAttentionType>>;

const resolved = alias(ecpayCallbackLog, 'resolved');

const UNMATCHED_OCCURRED_AT =
  sql<Date>`coalesce(${ecpayPaymentAttempt.paidAt}, ${ecpayPaymentAttempt.updatedAt})`.mapWith(
    ecpayPaymentAttempt.updatedAt,
  );

@Injectable()
export class EcpayAttentionService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findByOrganization(
    organizationSlug: string,
  ): Promise<EcpayAttentionItemDto[]> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const now = Date.now();
    const settleStale = new Date(now - SETTLE_GRACE_MS);
    const issueStale = new Date(now - ISSUE_GRACE_MS);

    const [
      refunds,
      invoices,
      unknownPrints,
      problems,
      callbacks,
      unmatched,
      unissuedPurchases,
    ] = await Promise.all([
      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          invoiceError: refund.invoiceError,
          occurredAt: refund.createdAt,
          orderId: order.id,
          orderNumber: order.orderNumber,
        })
        .from(refund)
        .innerJoin(order, eq(order.id, refund.orderId))
        .where(
          and(
            eq(order.sellerId, organizationId),
            lt(refund.createdAt, settleStale),
            or(
              and(
                isNotNull(refund.invoiceError),
                or(
                  isNull(refund.invoiceRetryAt),
                  gte(refund.invoiceAttempts, INVOICE_ATTENTION_ATTEMPTS),
                ),
                or(
                  ne(order.orderStatus, 'OrderReturned'),
                  notExists(
                    this.db
                      .select({ id: invoice.id })
                      .from(invoice)
                      .where(
                        and(
                          eq(invoice.orderId, order.id),
                          eq(invoice.status, 'pending'),
                        ),
                      ),
                  ),
                ),
              ),
              eq(refund.status, 'pending'),
            ),
          ),
        )
        .orderBy(desc(refund.createdAt))
        .limit(LIMIT_PER_TYPE),

      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          occurredAt: invoice.createdAt,
          orderId: order.id,
          orderNumber: order.orderNumber,
          contactMissing: sql<boolean>`${isInvoiceContactMissing()}`,
          deemedSaleAmount: invoice.deemedSaleAmount,
          status: sql<keyof typeof INVOICE_ATTENTION_TYPES>`${invoice.status}`,
        })
        .from(invoice)
        .innerJoin(order, eq(order.id, invoice.orderId))
        .innerJoin(organization, eq(organization.id, order.sellerId))
        .where(
          and(
            eq(order.sellerId, organizationId),
            or(
              and(
                eq(invoice.status, 'issued'),
                eq(order.orderStatus, 'OrderCancelled'),
                isNull(invoice.deemedSaleAmount),
              ),
              and(
                eq(invoice.status, 'issued'),
                lt(invoice.createdAt, issueStale),
                isDeemedSaleOutdated(),
              ),
              and(
                lt(invoice.createdAt, issueStale),
                or(
                  eq(invoice.status, 'issuing'),
                  and(
                    eq(invoice.status, 'pending'),
                    isNotNull(order.paymentDate),
                    isEffectiveOrder,
                  ),
                ),
              ),
            ),
          ),
        )
        .orderBy(desc(invoice.createdAt))
        .limit(LIMIT_PER_TYPE),

      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          occurredAt: invoicePrintJob.updatedAt,
          orderId: order.id,
          orderNumber: order.orderNumber,
        })
        .from(invoicePrintJob)
        .innerJoin(invoice, eq(invoice.id, invoicePrintJob.invoiceId))
        .innerJoin(order, eq(order.id, invoice.orderId))
        .where(
          and(
            eq(invoicePrintJob.organizationId, organizationId),
            eq(invoicePrintJob.status, 'unknown'),
            eq(invoice.status, 'issued'),
            lt(invoicePrintJob.updatedAt, settleStale),
          ),
        )
        .orderBy(desc(invoicePrintJob.updatedAt))
        .limit(LIMIT_PER_TYPE),

      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          occurredAt: order.updatedAt,
          orderId: order.id,
          orderNumber: order.orderNumber,
        })
        .from(order)
        .where(
          and(
            eq(order.sellerId, organizationId),
            isProblemAwaitingRecheck(now),
          ),
        )
        .orderBy(desc(order.updatedAt))
        .limit(LIMIT_PER_TYPE),

      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          error: ecpayCallbackLog.error,
          macValid: ecpayCallbackLog.macValid,
          occurredAt: ecpayCallbackLog.createdAt,
          orderId: order.id,
          orderNumber: order.orderNumber,
        })
        .from(ecpayCallbackLog)
        .innerJoin(
          ecpayPaymentAttempt,
          eq(
            ecpayPaymentAttempt.merchantTradeNo,
            ecpayCallbackLog.merchantTradeNo,
          ),
        )
        .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
        .where(
          and(
            eq(order.sellerId, organizationId),
            gte(
              ecpayCallbackLog.createdAt,
              new Date(now - CALLBACK_LOOKBACK_MS),
            ),
            // 綠界重送成功會是新的一列，失敗那列自己永遠不會被標記 handled
            notExists(
              this.db
                .select({ one: sql`1` })
                .from(resolved)
                .where(
                  and(
                    eq(
                      resolved.merchantTradeNo,
                      ecpayCallbackLog.merchantTradeNo,
                    ),
                    eq(resolved.handled, true),
                    gt(resolved.createdAt, ecpayCallbackLog.createdAt),
                  ),
                ),
            ),
            or(
              eq(ecpayCallbackLog.macValid, false),
              isNotNull(ecpayCallbackLog.error),
            ),
          ),
        )
        .orderBy(desc(ecpayCallbackLog.createdAt))
        .limit(LIMIT_PER_TYPE),

      this.db
        .select({
          amount: ecpayPaymentAttempt.paidAmount,
          confirmationNumber: order.confirmationNumber,
          currency: organization.currency,
          merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
          occurredAt: UNMATCHED_OCCURRED_AT,
          orderId: order.id,
          orderNumber: order.orderNumber,
          paymentMethod: order.paymentMethod,
          recognizedTradeNo: sql<
            string | null
          >`case when ${isNotNull(order.paymentDate)} then ${order.tradeNo} end`,
          refundError: ecpayPaymentAttempt.refundError,
          refundReason: ecpayPaymentAttempt.refundReason,
          refundStatus: ecpayPaymentAttempt.refundStatus,
          tradeNo: ecpayPaymentAttempt.tradeNo,
        })
        .from(ecpayPaymentAttempt)
        .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
        .innerJoin(organization, eq(organization.id, order.sellerId))
        .where(
          and(
            eq(order.sellerId, organizationId),
            or(
              inArray(ecpayPaymentAttempt.refundStatus, ['failed', 'manual']),
              and(
                eq(ecpayPaymentAttempt.refundStatus, 'pending'),
                lt(UNMATCHED_OCCURRED_AT, settleStale),
              ),
            ),
          ),
        )
        .orderBy(desc(UNMATCHED_OCCURRED_AT))
        .limit(LIMIT_PER_TYPE),

      this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          detail: prepaidPurchase.issueError,
          occurredAt: sql<Date>`${order.paymentDate}`.mapWith(
            order.paymentDate,
          ),
          orderId: order.id,
          orderNumber: order.orderNumber,
        })
        .from(prepaidPurchase)
        .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
        .where(
          and(
            eq(order.sellerId, organizationId),
            isNotNull(order.paymentDate),
            isEffectiveOrder,
            isIssueOverdue(now),
          ),
        )
        .orderBy(desc(order.paymentDate))
        .limit(LIMIT_PER_TYPE),
    ]);

    return [
      ...refunds.map(({ invoiceError, ...rest }) => ({
        ...rest,
        detail: invoiceError,
        type: invoiceError
          ? ('invoiceSettlementFailed' as const)
          : ('refundUnconfirmed' as const),
      })),
      ...invoices.map(
        ({ contactMissing, deemedSaleAmount, status, ...rest }) => ({
          ...rest,
          detail:
            status === 'pending' && contactMissing
              ? CONTACT_MISSING_DETAIL
              : null,
          type:
            deemedSaleAmount !== null && status === 'issued'
              ? ('staffMealInvoiceNotCorrected' as const)
              : INVOICE_ATTENTION_TYPES[status],
        }),
      ),
      ...unknownPrints.map((row) => ({
        ...row,
        detail: null,
        type: 'invoicePrintUnknown' as const,
      })),
      ...problems.map((row) => ({
        ...row,
        detail: null,
        type: 'paymentProblem' as const,
      })),
      ...callbacks.map(({ error, macValid, ...rest }) => ({
        ...rest,
        detail: macValid ? error : '驗簽失敗',
        type: 'callbackFailed' as const,
      })),
      ...unmatched.map(
        ({
          amount,
          confirmationNumber,
          occurredAt,
          orderId,
          orderNumber,
          refundError,
          refundReason,
          refundStatus,
          ...payment
        }) => ({
          confirmationNumber,
          detail: refundError,
          occurredAt,
          orderId,
          orderNumber,
          type: 'unmatchedPayment' as const,
          unmatchedPayment: {
            ...payment,
            amount,
            refundReason,
            refundStatus: refundStatus!,
          },
        }),
      ),
      ...unissuedPurchases.map((row) => ({
        ...row,
        type: 'prepaidNotIssued' as const,
      })),
    ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  }
}
