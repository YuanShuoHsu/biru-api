import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { invoice, invoiceAllowance } from '../db/schema/invoices.js';
import type { InvoiceStatus } from '../db/schema/invoices.js';
import { order } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import { BUSINESS_TAX_RATE } from '../common/constants/business-tax.js';
import { platformMonthStart } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { COUNTED_AT, isCountedOrder } from '../orders/counted-orders.js';

import { roundMoney } from './break-even-report.service.js';
import type {
  InvoiceAnomalyDto,
  InvoicePeriodReportResponseDto,
  InvoicePeriodTotalsDto,
} from './dto/invoice-period-report.dto.js';

const totalsOf = (amount: SQL) => ({
  count: sql<number>`count(*)::int`,
  amount: sql<string>`coalesce(sum(${amount}), 0)`,
  tax: sql<string>`coalesce(sum(${amount} - round(${amount} / ${1 + BUSINESS_TAX_RATE}::numeric)), 0)`,
});

const toTotals = (row: {
  count: number;
  amount: string;
  tax: string;
}): InvoicePeriodTotalsDto => ({
  count: row.count,
  amount: Number(row.amount),
  tax: Number(row.tax),
});

const byCountedAt = (a: InvoiceAnomalyDto, b: InvoiceAnomalyDto) =>
  a.countedAt.getTime() - b.countedAt.getTime() ||
  a.orderNumber.localeCompare(b.orderNumber);

@Injectable()
export class InvoicePeriodReportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getInvoicePeriodReport(
    organizationId: string,
    period: string,
  ): Promise<InvoicePeriodReportResponseDto> {
    const [year, month] = period.split('-').map(Number);
    const since = platformMonthStart(year, month - 1);
    const until = platformMonthStart(year, month + 1);
    const inPeriod = (column: Parameters<typeof gte>[0]) =>
      and(
        gte(column, utcTimestampParam(since)),
        lt(column, utcTimestampParam(until)),
      );
    const salesAmount = sql`round(${order.total})`;

    const anomalyColumns = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      total: order.total,
      countedAt: sql<Date>`${COUNTED_AT}`.mapWith(order.orderDate),
      invoiceStatus: sql<InvoiceStatus | null>`(${this.db
        .select({ status: invoice.status })
        .from(invoice)
        .where(eq(invoice.orderId, order.id))
        .orderBy(desc(invoice.createdAt))
        .limit(1)})`,
    };

    const [[issued], [voided], [allowances], notIssued, failedRefunds] =
      await Promise.all([
        this.db
          .select(totalsOf(salesAmount))
          .from(invoice)
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(
            and(
              eq(order.sellerId, organizationId),
              inArray(invoice.status, ['issued', 'voided']),
              inPeriod(invoice.invoiceDate),
            ),
          ),
        this.db
          .select(totalsOf(salesAmount))
          .from(invoice)
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(
            and(
              eq(order.sellerId, organizationId),
              eq(invoice.status, 'voided'),
              inPeriod(invoice.invoiceDate),
            ),
          ),
        this.db
          .select(totalsOf(sql`${invoiceAllowance.amount}`))
          .from(invoiceAllowance)
          .innerJoin(invoice, eq(invoice.id, invoiceAllowance.invoiceId))
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(
            and(
              eq(order.sellerId, organizationId),
              inPeriod(invoiceAllowance.issuedAt),
            ),
          ),
        this.db
          .select(anomalyColumns)
          .from(order)
          .where(
            and(
              eq(order.sellerId, organizationId),
              inPeriod(COUNTED_AT),
              isCountedOrder,
              ne(order.orderStatus, 'OrderReturned'),
              gt(order.total, '0'),
              notExists(
                this.db
                  .select({ id: invoice.id })
                  .from(invoice)
                  .where(
                    and(
                      eq(invoice.orderId, order.id),
                      eq(invoice.status, 'issued'),
                    ),
                  ),
              ),
            ),
          ),
        this.db
          .select({
            ...anomalyColumns,
            refundId: refund.id,
            error: refund.invoiceError,
          })
          .from(refund)
          .innerJoin(order, eq(order.id, refund.orderId))
          .where(
            and(
              eq(order.sellerId, organizationId),
              or(
                eq(refund.invoiceAction, 'failed'),
                isNotNull(refund.invoiceError),
              ),
              inPeriod(refund.createdAt),
            ),
          ),
      ]);

    const issuedTotals = toTotals(issued);
    const voidedTotals = toTotals(voided);
    const allowanceTotals = toTotals(allowances);

    return {
      period,
      since,
      until,
      issued: issuedTotals,
      voided: voidedTotals,
      allowances: allowanceTotals,
      net: {
        amount: roundMoney(
          issuedTotals.amount - voidedTotals.amount - allowanceTotals.amount,
        ),
        tax: roundMoney(
          issuedTotals.tax - voidedTotals.tax - allowanceTotals.tax,
        ),
      },
      anomalies: [
        ...notIssued.map((row) => ({
          ...row,
          total: Number(row.total),
          kind: 'notIssued' as const,
          refundId: null,
          error: null,
        })),
        ...failedRefunds.map((row) => ({
          ...row,
          total: Number(row.total),
          kind: 'refundInvoiceFailed' as const,
        })),
      ].sort(byCountedAt),
    };
  }
}
