import { eq, sql } from 'drizzle-orm';

import { platformDateString } from '../common/constants/timezone.js';
import {
  inventoryReceipt,
  supplier,
  supplierBill,
  type Supplier,
} from '../db/schema/inventory.js';

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340081&flno=29
const FILING_LIMIT_YEARS = 10;

export const SUPPLIER_BILL_REMINDER_DAYS = 3;

const DAYS_PER_CREDIT_MONTH = 30;

const dateString = (year: number, monthIndex: number, day: number) =>
  new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);

const partsOf = (date: string) => {
  const [year, month, day] = date.split('-').map(Number);

  return { year, monthIndex: month - 1, day };
};

/** 月結 30 天＝次月底、45 天＝次月底再加 15 天、0 天＝當月底 */
export const dueOnOf = (
  {
    paymentTerms,
    paymentTermDays,
  }: Pick<Supplier, 'paymentTerms' | 'paymentTermDays'>,
  suppliedOn: string,
): string | null => {
  const { year, monthIndex, day } = partsOf(suppliedOn);
  const days = paymentTermDays ?? 0;

  switch (paymentTerms) {
    case 'onDelivery':
      return suppliedOn;
    case 'netDays':
      return dateString(year, monthIndex, day + days);
    case 'monthEnd':
      return dateString(
        year,
        monthIndex + 1 + Math.floor(days / DAYS_PER_CREDIT_MONTH),
        days % DAYS_PER_CREDIT_MONTH,
      );
    case null:
      return null;
  }
};

export const suppliedOnOf = (
  receivedAts: Date[],
  invoiceDate: string | null | undefined,
): string | null =>
  receivedAts.length
    ? platformDateString(
        new Date(Math.max(...receivedAts.map((date) => date.getTime()))),
      )
    : (invoiceDate ?? null);

export const invoicePeriodOf = (invoiceDate: string): string => {
  const { year, monthIndex } = partsOf(invoiceDate);

  return dateString(year, monthIndex - (monthIndex % 2), 1).slice(0, 7);
};

export const isFilingPeriodAllowed = (
  filingPeriod: string,
  invoiceDate: string,
): boolean => {
  const { year, monthIndex } = partsOf(invoiceDate);

  return (
    filingPeriod >= invoicePeriodOf(invoiceDate) &&
    filingPeriod <=
      dateString(year + FILING_LIMIT_YEARS, monthIndex, 1).slice(0, 7)
  );
};

export const receiptInvoiceMissing = sql<boolean>`(exists (
    select 1 from ${supplier}
    where ${eq(supplier.id, inventoryReceipt.supplierId)} and ${eq(supplier.uniformInvoice, true)}
  ) and not exists (
    select 1 from ${supplierBill}
    where ${eq(supplierBill.id, inventoryReceipt.supplierBillId)} and ${supplierBill.invoiceNumber} is not null
  ))`;
