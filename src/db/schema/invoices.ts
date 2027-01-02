import { relations, sql } from 'drizzle-orm';
import {
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { ecpayInvoiceMerchant } from './ecpay-merchants.js';
import { order } from './orders.js';
import { organization } from './organizations.js';
import { printCopyEnum, printJobStatusEnum } from './printers.js';
import { refund } from './refunds.js';
import { user } from './users.js';

export const invoiceTypeEnum = pgEnum('invoice_type', [
  'personal',
  'company',
  'donate',
]);
export type InvoiceType = (typeof invoiceTypeEnum.enumValues)[number];

export const invoiceCarrierTypeEnum = pgEnum('invoice_carrier_type', [
  'individual',
  'mobile',
  'certificate',
]);
export type InvoiceCarrierType =
  (typeof invoiceCarrierTypeEnum.enumValues)[number];

export const invoiceStatusEnum = pgEnum('invoice_status', [
  'pending',
  'issuing',
  'issued',
  'voided',
]);
export type InvoiceStatus = (typeof invoiceStatusEnum.enumValues)[number];

// https://schema.org/PaymentStatusType
export const paymentStatusEnum = pgEnum('payment_status', [
  'PaymentDue',
  'PaymentPastDue',
  'PaymentComplete',
  'PaymentDeclined',
]);
export type PaymentStatus = (typeof paymentStatusEnum.enumValues)[number];

// https://schema.org/Invoice
export const invoice = pgTable(
  'invoice',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'cascade' }),
    type: invoiceTypeEnum('type').notNull(),
    carrierType: invoiceCarrierTypeEnum('carrier_type'),
    carrierNum: text('carrier_num'),
    email: text('email'),
    customerIdentifier: text('customer_identifier'),
    customerName: text('customer_name'),
    customerAddr: text('customer_addr'),
    donateCode: text('donate_code'),
    // 有值即員工免費餐點視為銷售、以門市自己為買受人的發票，金額是時價；一般發票為 null，金額是訂單總額
    deemedSaleAmount: numeric('deemed_sale_amount', {
      precision: 10,
      scale: 2,
    }),
    paymentStatus: paymentStatusEnum('payment_status')
      .notNull()
      .default('PaymentDue'),
    status: invoiceStatusEnum('status').notNull().default('pending'),
    invoiceNumber: text('invoice_number'),
    invoiceDate: timestamp('invoice_date'),
    randomNumber: text('random_number'),
    relateNumber: text('relate_number'),
    merchantId: text('merchant_id').references(
      () => ecpayInvoiceMerchant.merchantId,
    ),
    voidedAt: timestamp('voided_at'),
    voidedBy: text('voided_by'),
    voidConsentedAt: timestamp('void_consented_at'),
    voidReason: text('void_reason'),
    printedAt: timestamp('printed_at'),
    printResetCount: integer('print_reset_count').notNull().default(0),
    printResetReason: text('print_reset_reason'),
    ...timestamps,
  },
  (table) => [
    index('invoice_orderId_idx').on(table.orderId),
    index('invoice_unissued_updatedAt_idx')
      .on(table.updatedAt)
      .where(sql`${table.status} in ('pending', 'issuing')`),
    uniqueIndex('invoice_activeOrderId_idx')
      .on(table.orderId)
      .where(
        sql`${table.status} <> 'voided' and ${table.deemedSaleAmount} is null`,
      ),
    uniqueIndex('invoice_activeDeemedSaleOrderId_idx')
      .on(table.orderId)
      .where(
        sql`${table.status} <> 'voided' and ${table.deemedSaleAmount} is not null`,
      ),
  ],
).enableRLS();

export type Invoice = typeof invoice.$inferSelect;

export const invoiceAllowance = pgTable(
  'invoice_allowance',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoice.id, { onDelete: 'cascade' }),
    refundId: text('refund_id').references(() => refund.id, {
      onDelete: 'set null',
    }),
    allowanceNo: text('allowance_no').notNull(),
    amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
    remainingAmount: numeric('remaining_amount', {
      precision: 10,
      scale: 2,
    }).notNull(),
    issuedAt: timestamp('issued_at').notNull(),
    ...timestamps,
  },
  (table) => [
    index('invoiceAllowance_invoiceId_idx').on(table.invoiceId),
    uniqueIndex('invoiceAllowance_refundId_unique').on(table.refundId),
  ],
).enableRLS();

export type InvoiceAllowance = typeof invoiceAllowance.$inferSelect;

export const invoicePrintJob = pgTable(
  'invoice_print_job',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoice.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    copy: printCopyEnum('copy').notNull(),
    status: printJobStatusEnum('status').notNull().default('queued'),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at'),
    finishedAt: timestamp('finished_at'),
    ...timestamps,
  },
  (table) => [
    index('invoicePrintJob_invoiceId_idx').on(table.invoiceId),
    index('invoicePrintJob_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    // 同一張發票同時只能有一份正本在途，否則兩份都可能印出來
    uniqueIndex('invoicePrintJob_inFlightOriginal_idx')
      .on(table.invoiceId)
      .where(
        sql`${table.copy} = 'original' and ${table.status} in ('queued', 'sent', 'unknown')`,
      ),
  ],
).enableRLS();

export type InvoicePrintJob = typeof invoicePrintJob.$inferSelect;

export const invoiceFilingReminder = pgTable(
  'invoice_filing_reminder',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    period: text('period').notNull(),
    sentAt: timestamp('sent_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('invoice_filing_reminder_recipient_uidx').on(
      table.organizationId,
      table.period,
      table.userId,
    ),
    index('invoice_filing_reminder_userId_idx').on(table.userId),
  ],
).enableRLS();

export const INVOICE_RECONCILIATION_DIFFERENCE_KINDS = [
  'missingInEcpay',
  'missingInBiru',
  'amountMismatch',
  'statusMismatch',
] as const;

export interface InvoiceReconciliationDifference {
  kind: (typeof INVOICE_RECONCILIATION_DIFFERENCE_KINDS)[number];
  invoiceNumber: string;
  orderId: string | null;
  confirmationNumber: string | null;
  biruAmount: number | null;
  ecpayAmount: number | null;
  biruVoided: boolean | null;
  ecpayVoided: boolean | null;
}

export const invoiceReconciliation = pgTable(
  'invoice_reconciliation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    period: text('period').notNull(),
    checkedThrough: date('checked_through').notNull(),
    checkedAt: timestamp('checked_at').notNull(),
    biruCount: integer('biru_count').notNull(),
    biruAmount: integer('biru_amount').notNull(),
    ecpayCount: integer('ecpay_count').notNull(),
    ecpayAmount: integer('ecpay_amount').notNull(),
    differences: jsonb('differences')
      .$type<InvoiceReconciliationDifference[]>()
      .notNull(),
  },
  (table) => [
    uniqueIndex('invoice_reconciliation_organization_period_uidx').on(
      table.organizationId,
      table.period,
    ),
  ],
).enableRLS();

export const invoiceRelations = relations(invoice, ({ many, one }) => ({
  allowances: many(invoiceAllowance),
  order: one(order, {
    fields: [invoice.orderId],
    references: [order.id],
  }),
  printJobs: many(invoicePrintJob),
}));

export const invoicePrintJobRelations = relations(
  invoicePrintJob,
  ({ one }) => ({
    invoice: one(invoice, {
      fields: [invoicePrintJob.invoiceId],
      references: [invoice.id],
    }),
  }),
);

export const invoiceAllowanceRelations = relations(
  invoiceAllowance,
  ({ one }) => ({
    invoice: one(invoice, {
      fields: [invoiceAllowance.invoiceId],
      references: [invoice.id],
    }),
  }),
);
