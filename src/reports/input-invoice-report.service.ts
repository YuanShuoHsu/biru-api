import { Inject, Injectable } from '@nestjs/common';

import { and, asc, eq, inArray, lt } from 'drizzle-orm';

import { roundMoney } from '../common/utils/money.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import {
  inventoryReceipt,
  supplier,
  supplierBill,
} from '../db/schema/inventory.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { receiptTotalCost } from '../inventory/inventory-transactions.service.js';
import { receiptInvoiceMissing } from '../inventory/supplier-billing.js';

import type { InputInvoiceReportResponseDto } from './dto/input-invoice-report.dto.js';
import {
  periodRange,
  type TaxpayerStore,
} from './invoice-period-report.service.js';

type InputInvoice = InputInvoiceReportResponseDto['rows'][number];

const totalsOf = (rows: InputInvoice[]) => {
  const sumOf = (field: 'taxAmount' | 'totalAmount' | 'untaxedAmount') =>
    roundMoney(rows.reduce((sum, row) => sum + row[field], 0));

  return {
    count: rows.length,
    untaxedAmount: sumOf('untaxedAmount'),
    taxAmount: sumOf('taxAmount'),
    totalAmount: sumOf('totalAmount'),
  };
};

@Injectable()
export class InputInvoiceReportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getInputInvoiceReport(
    stores: TaxpayerStore[],
    period: string,
  ): Promise<InputInvoiceReportResponseDto> {
    const organizationIds = stores.map(({ id }) => id);
    const { until } = periodRange(period);

    const [bills, receipts] = await Promise.all([
      this.db
        .select({
          id: supplierBill.id,
          organizationId: supplierBill.organizationId,
          invoiceNumber: supplierBill.invoiceNumber,
          invoiceDate: supplierBill.invoiceDate,
          supplierName: supplier.name,
          supplierTaxId: supplier.taxId,
          untaxedAmount: supplierBill.untaxedAmount,
          taxAmount: supplierBill.taxAmount,
          totalAmount: supplierBill.totalAmount,
          inputTaxDeductible: supplierBill.inputTaxDeductible,
        })
        .from(supplierBill)
        .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
        .where(
          and(
            inArray(supplierBill.organizationId, organizationIds),
            eq(supplierBill.filingPeriod, period),
          ),
        )
        .orderBy(
          asc(supplierBill.invoiceDate),
          asc(supplierBill.invoiceNumber),
        ),
      this.db
        .select({
          receiptId: inventoryReceipt.id,
          organizationId: inventoryReceipt.organizationId,
          receivedAt: inventoryReceipt.receivedAt,
          supplierName: supplier.name,
          totalCost: receiptTotalCost,
        })
        .from(inventoryReceipt)
        .innerJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
        .where(
          and(
            inArray(inventoryReceipt.organizationId, organizationIds),
            lt(inventoryReceipt.receivedAt, utcTimestampParam(until)),
            receiptInvoiceMissing,
          ),
        )
        .orderBy(asc(inventoryReceipt.receivedAt), asc(inventoryReceipt.id)),
    ]);

    const storesById = new Map(stores.map((store) => [store.id, store]));
    const withStore = <T extends { organizationId: string }>({
      organizationId,
      ...row
    }: T) => {
      const { name, slug } = storesById.get(organizationId)!;

      return { ...row, organizationName: name, organizationSlug: slug };
    };
    const rows = bills.map(withStore).map((row) => ({
      ...row,
      invoiceNumber: row.invoiceNumber!,
      invoiceDate: row.invoiceDate!,
      untaxedAmount: Number(row.untaxedAmount),
      taxAmount: Number(row.taxAmount),
      totalAmount: Number(row.totalAmount),
    }));

    return {
      period,
      stores: stores.map(({ name, slug }) => ({ name, slug })),
      totals: totalsOf(rows),
      deductible: totalsOf(rows.filter((row) => row.inputTaxDeductible)),
      rows,
      missing: receipts.map(withStore).map((row) => ({
        ...row,
        totalCost: row.totalCost === null ? null : Number(row.totalCost),
      })),
    };
  }
}
