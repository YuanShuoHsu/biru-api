import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  desc,
  eq,
  exists,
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
  type SQL,
} from 'drizzle-orm';

import {
  invoice,
  invoiceAllowance,
  invoiceReconciliation,
} from '../db/schema/invoices.js';
import type { InvoiceStatus, InvoiceType } from '../db/schema/invoices.js';
import { organizationInvoiceSetting } from '../db/schema/ecpay-merchants.js';
import { order } from '../db/schema/orders.js';
import { member, organization } from '../db/schema/organizations.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import { BUSINESS_TAX_RATE } from '../common/constants/business-tax.js';
import { platformMonthStart } from '../common/constants/timezone.js';
import { roundMoney } from '../common/utils/money.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import {
  COUNTED_AT,
  isCountedOrder,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';

import type {
  InvoiceAnomalyDto,
  InvoiceReconciliationDto,
  InvoicePeriodReportResponseDto,
  InvoicePeriodTotalsDto,
} from './dto/invoice-period-report.dto.js';

const isCompanyInvoice = sql<boolean>`${invoice.type} = 'company'`;

const totalsOf = (amount: SQL) => ({
  company: isCompanyInvoice,
  count: sql<number>`count(*)::int`,
  amount: sql<string>`coalesce(sum(${amount}), 0)`,
  invoiceTax: sql<string>`coalesce(sum(${amount} - round(${amount} / ${1 + BUSINESS_TAX_RATE}::numeric)), 0)`,
});

interface TotalsRow {
  company: boolean;
  count: number;
  amount: string;
  invoiceTax: string;
}

interface SplitTotals {
  company: { count: number; amount: number; tax: number };
  consumer: { count: number; amount: number };
}

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340081&flno=32-1
const taxIncludedIn = (amount: number) =>
  Math.round((amount * BUSINESS_TAX_RATE) / (1 + BUSINESS_TAX_RATE));

const splitTotals = (rows: TotalsRow[]): SplitTotals => {
  const company = rows.find((row) => row.company);
  const consumer = rows.find((row) => !row.company);

  return {
    company: {
      count: company?.count ?? 0,
      amount: Number(company?.amount ?? 0),
      tax: Number(company?.invoiceTax ?? 0),
    },
    consumer: {
      count: consumer?.count ?? 0,
      amount: Number(consumer?.amount ?? 0),
    },
  };
};

const toTotals = ({
  company,
  consumer,
}: SplitTotals): InvoicePeriodTotalsDto => ({
  count: company.count + consumer.count,
  amount: roundMoney(company.amount + consumer.amount),
  tax: company.tax + taxIncludedIn(consumer.amount),
});

export const periodRange = (period: string) => {
  const [year, month] = period.split('-').map(Number);
  const since = platformMonthStart(year, month - 1);
  const until = platformMonthStart(year, month + 1);
  const inPeriod = (column: Parameters<typeof gte>[0]) =>
    and(
      gte(column, utcTimestampParam(since)),
      lt(column, utcTimestampParam(until)),
    );

  return { since, until, inPeriod };
};

export const salesAmount = sql<string>`coalesce(${invoice.deemedSaleAmount}, round(${order.total}))`;

type InPeriod = ReturnType<typeof periodRange>['inPeriod'];

const issuedInPeriod = (organizationIds: string[], inPeriod: InPeriod) =>
  and(
    inArray(order.sellerId, organizationIds),
    inArray(invoice.status, ['issued', 'voided']),
    inPeriod(invoice.invoiceDate),
  );

const allowancesInPeriod = (organizationIds: string[], inPeriod: InPeriod) =>
  and(
    inArray(order.sellerId, organizationIds),
    inPeriod(invoiceAllowance.issuedAt),
  );

export interface TaxpayerStore {
  id: string;
  name: string;
  slug: string;
}

export interface InvoiceDetailRow {
  kind: 'invoice' | 'allowance';
  issuedAt: Date | null;
  invoiceNumber: string | null;
  allowanceNumber: string | null;
  type: InvoiceType;
  customerIdentifier: string | null;
  confirmationNumber: string | null;
  storeName: string;
  amount: number;
  tax: number | null;
  status: InvoiceStatus | null;
  voidedAt: Date | null;
}

const companyTaxOf = (type: InvoiceType, amount: number) =>
  type === 'company'
    ? roundMoney(amount - Math.round(amount / (1 + BUSINESS_TAX_RATE)))
    : null;

const byIssuedAt = (a: InvoiceDetailRow, b: InvoiceDetailRow) =>
  (a.issuedAt?.getTime() ?? 0) - (b.issuedAt?.getTime() ?? 0) ||
  (a.invoiceNumber ?? '').localeCompare(b.invoiceNumber ?? '') ||
  a.kind.localeCompare(b.kind);

const byCountedAt = (a: InvoiceAnomalyDto, b: InvoiceAnomalyDto) =>
  a.countedAt.getTime() - b.countedAt.getTime() ||
  a.orderNumber.localeCompare(b.orderNumber);

type ReconciliationDifference = InvoiceReconciliationDto['differences'][number];

const differenceKey = ({ invoiceNumber, kind }: ReconciliationDifference) =>
  `${kind}:${invoiceNumber}`;

const mergeReconciliations = (
  rows: InvoiceReconciliationDto[],
): InvoiceReconciliationDto | null =>
  rows.length
    ? rows.reduce((merged, row) => {
        const seen = new Set(merged.differences.map(differenceKey));

        return {
          checkedThrough:
            row.checkedThrough < merged.checkedThrough
              ? row.checkedThrough
              : merged.checkedThrough,
          checkedAt:
            row.checkedAt < merged.checkedAt ? row.checkedAt : merged.checkedAt,
          biruCount: merged.biruCount + row.biruCount,
          biruAmount: merged.biruAmount + row.biruAmount,
          ecpayCount: merged.ecpayCount + row.ecpayCount,
          ecpayAmount: merged.ecpayAmount + row.ecpayAmount,
          // 對不到訂單的發票列在每間用同一個特店的門市，合併時只留一筆
          differences: [
            ...merged.differences,
            ...row.differences.filter(
              (difference) => !seen.has(differenceKey(difference)),
            ),
          ].sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber)),
        };
      })
    : null;

@Injectable()
export class InvoicePeriodReportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  /** 營業稅以統一編號申報：同統編的門市一起彙總，但只含這位使用者看得到報表的門市 */
  async findTaxpayerStores(
    organizationId: string,
    viewer: { id: string; isPlatformAdmin: boolean },
  ): Promise<TaxpayerStore[]> {
    const setting = await this.db.query.organizationInvoiceSetting.findFirst({
      where: eq(organizationInvoiceSetting.organizationId, organizationId),
      columns: { taxId: true },
    });

    return this.db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      })
      .from(organization)
      .leftJoin(
        organizationInvoiceSetting,
        eq(organizationInvoiceSetting.organizationId, organization.id),
      )
      .where(
        or(
          eq(organization.id, organizationId),
          setting?.taxId
            ? and(
                eq(organizationInvoiceSetting.taxId, setting.taxId),
                // 統編由各門市 owner 自己填，不能靠填別店的統編看到別店的發票
                viewer.isPlatformAdmin
                  ? undefined
                  : exists(
                      this.db
                        .select({ id: member.id })
                        .from(member)
                        .where(
                          and(
                            eq(member.organizationId, organization.id),
                            eq(member.userId, viewer.id),
                            eq(member.role, 'owner'),
                          ),
                        ),
                    ),
              )
            : undefined,
        ),
      )
      .orderBy(asc(organization.createdAt), asc(organization.id));
  }

  async getInvoicePeriodReport(
    stores: TaxpayerStore[],
    period: string,
  ): Promise<InvoicePeriodReportResponseDto> {
    const organizationIds = stores.map(({ id }) => id);
    const { since, until, inPeriod } = periodRange(period);

    const anomalyColumns = {
      orderId: order.id,
      confirmationNumber: order.confirmationNumber,
      orderNumber: order.orderNumber,
      organizationId: order.sellerId,
      total: order.total,
      countedAt: sql<Date>`${COUNTED_AT}`.mapWith(order.orderDate),
      invoiceStatus: sql<InvoiceStatus | null>`(${this.db
        .select({ status: invoice.status })
        .from(invoice)
        .where(eq(invoice.orderId, order.id))
        // 同一張訂單有兩張發票時，先看還沒開的那張
        .orderBy(
          desc(inArray(invoice.status, ['pending', 'issuing'])),
          desc(invoice.createdAt),
        )
        .limit(1)})`,
    };

    const [issued, deemedSales, voided, allowances, notIssued, failedRefunds] =
      await Promise.all([
        this.db
          .select(totalsOf(salesAmount))
          .from(invoice)
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(issuedInPeriod(organizationIds, inPeriod))
          .groupBy(isCompanyInvoice),
        this.db
          .select(totalsOf(salesAmount))
          .from(invoice)
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(
            and(
              inArray(order.sellerId, organizationIds),
              eq(invoice.status, 'issued'),
              isNotNull(invoice.deemedSaleAmount),
              inPeriod(invoice.invoiceDate),
            ),
          )
          .groupBy(isCompanyInvoice),
        this.db
          .select(totalsOf(salesAmount))
          .from(invoice)
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(
            and(
              inArray(order.sellerId, organizationIds),
              eq(invoice.status, 'voided'),
              inPeriod(invoice.invoiceDate),
            ),
          )
          .groupBy(isCompanyInvoice),
        this.db
          .select(totalsOf(sql`${invoiceAllowance.amount}`))
          .from(invoiceAllowance)
          .innerJoin(invoice, eq(invoice.id, invoiceAllowance.invoiceId))
          .innerJoin(order, eq(order.id, invoice.orderId))
          .where(allowancesInPeriod(organizationIds, inPeriod))
          .groupBy(isCompanyInvoice),
        this.db
          .select(anomalyColumns)
          .from(order)
          .where(
            and(
              inArray(order.sellerId, organizationIds),
              inPeriod(COUNTED_AT),
              isCountedOrder,
              ne(order.orderStatus, 'OrderReturned'),
              isNotFullyRefunded,
              or(
                and(
                  gt(order.total, '0'),
                  notExists(
                    this.db
                      .select({ id: invoice.id })
                      .from(invoice)
                      .where(
                        and(
                          eq(invoice.orderId, order.id),
                          eq(invoice.status, 'issued'),
                          isNull(invoice.deemedSaleAmount),
                        ),
                      ),
                  ),
                ),
                exists(
                  this.db
                    .select({ id: invoice.id })
                    .from(invoice)
                    .where(
                      and(
                        eq(invoice.orderId, order.id),
                        inArray(invoice.status, ['pending', 'issuing']),
                        isNotNull(invoice.deemedSaleAmount),
                      ),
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
              inArray(order.sellerId, organizationIds),
              or(
                eq(refund.invoiceAction, 'failed'),
                isNotNull(refund.invoiceError),
              ),
              lt(refund.createdAt, utcTimestampParam(until)),
            ),
          ),
      ]);

    const reconciliations = await this.db.query.invoiceReconciliation.findMany({
      where: and(
        inArray(invoiceReconciliation.organizationId, organizationIds),
        eq(invoiceReconciliation.period, period),
      ),
      columns: { id: false, period: false },
    });
    const slugs = new Map(stores.map(({ id, slug }) => [id, slug]));
    const withStore = <T extends { organizationId: string }>({
      organizationId,
      ...row
    }: T) => ({ ...row, organizationSlug: slugs.get(organizationId)! });

    const issuedSplit = splitTotals(issued);
    const voidedSplit = splitTotals(voided);
    const allowanceSplit = splitTotals(allowances);
    const issuedTotals = toTotals(issuedSplit);
    const voidedTotals = toTotals(voidedSplit);
    const allowanceTotals = toTotals(allowanceSplit);

    return {
      period,
      since,
      until,
      stores: stores.map(({ name, slug }) => ({ name, slug })),
      issued: issuedTotals,
      voided: voidedTotals,
      allowances: allowanceTotals,
      deemedSales: toTotals(splitTotals(deemedSales)),
      net: {
        amount: roundMoney(
          issuedTotals.amount - voidedTotals.amount - allowanceTotals.amount,
        ),
        tax: roundMoney(
          issuedSplit.company.tax -
            voidedSplit.company.tax +
            taxIncludedIn(
              issuedSplit.consumer.amount - voidedSplit.consumer.amount,
            ) -
            allowanceTotals.tax,
        ),
      },
      anomalies: [
        ...notIssued.map(withStore).map((row) => ({
          ...row,
          total: Number(row.total),
          kind: 'notIssued' as const,
          refundId: null,
          error: null,
        })),
        ...failedRefunds.map(withStore).map((row) => ({
          ...row,
          total: Number(row.total),
          kind: 'refundInvoiceFailed' as const,
        })),
      ].sort(byCountedAt),
      reconciliation: mergeReconciliations(
        reconciliations.map(({ organizationId, differences, ...row }) => ({
          ...row,
          differences: differences.map((difference) => ({
            ...difference,
            organizationSlug:
              difference.orderId === null ? null : slugs.get(organizationId)!,
          })),
        })),
      ),
    };
  }

  async getInvoiceDetails(
    organizationIds: string[],
    period: string,
  ): Promise<InvoiceDetailRow[]> {
    const { inPeriod } = periodRange(period);
    const invoiceColumns = {
      invoiceNumber: invoice.invoiceNumber,
      type: invoice.type,
      customerIdentifier: invoice.customerIdentifier,
      confirmationNumber: order.confirmationNumber,
      storeName: organization.name,
    };

    const [invoices, allowances] = await Promise.all([
      this.db
        .select({
          ...invoiceColumns,
          issuedAt: invoice.invoiceDate,
          amount: salesAmount,
          status: invoice.status,
          voidedAt: invoice.voidedAt,
        })
        .from(invoice)
        .innerJoin(order, eq(order.id, invoice.orderId))
        .innerJoin(organization, eq(organization.id, order.sellerId))
        .where(issuedInPeriod(organizationIds, inPeriod)),
      this.db
        .select({
          ...invoiceColumns,
          issuedAt: invoiceAllowance.issuedAt,
          allowanceNumber: invoiceAllowance.allowanceNo,
          amount: invoiceAllowance.amount,
        })
        .from(invoiceAllowance)
        .innerJoin(invoice, eq(invoice.id, invoiceAllowance.invoiceId))
        .innerJoin(order, eq(order.id, invoice.orderId))
        .innerJoin(organization, eq(organization.id, order.sellerId))
        .where(allowancesInPeriod(organizationIds, inPeriod)),
    ]);

    return [
      ...invoices.map((row) => ({
        ...row,
        kind: 'invoice' as const,
        allowanceNumber: null,
        amount: Number(row.amount),
        tax: companyTaxOf(row.type, Number(row.amount)),
      })),
      ...allowances.map((row) => ({
        ...row,
        kind: 'allowance' as const,
        amount: Number(row.amount),
        tax: companyTaxOf(row.type, Number(row.amount)),
        status: null,
        voidedAt: null,
      })),
    ].sort(byIssuedAt);
  }
}
