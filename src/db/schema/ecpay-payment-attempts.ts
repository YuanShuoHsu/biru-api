import {
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { ecpayPaymentMerchant } from './ecpay-merchants.js';
import { order } from './orders.js';

export const ecpayIntegrationEnum = pgEnum('ecpay_integration', [
  'aio',
  'embedded',
]);
export type EcpayIntegration = (typeof ecpayIntegrationEnum.enumValues)[number];

export const ecpayAttemptRefundStatusEnum = pgEnum(
  'ecpay_attempt_refund_status',
  ['pending', 'refunded', 'failed', 'manual'],
);
export type EcpayAttemptRefundStatus =
  (typeof ecpayAttemptRefundStatusEnum.enumValues)[number];

export const ecpayAttemptRefundReasonEnum = pgEnum(
  'ecpay_attempt_refund_reason',
  ['duplicate', 'cancelled', 'amountMismatch'],
);
export type EcpayAttemptRefundReason =
  (typeof ecpayAttemptRefundReasonEnum.enumValues)[number];

export const ecpayPaymentAttempt = pgTable(
  'ecpay_payment_attempt',
  {
    merchantTradeNo: text('merchant_trade_no').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'cascade' }),
    integration: ecpayIntegrationEnum('integration').notNull(),
    merchantId: text('merchant_id').references(
      () => ecpayPaymentMerchant.merchantId,
    ),
    returnUrl: text('return_url'),
    chargeFee: numeric('charge_fee', { precision: 10, scale: 2 }),
    paymentRequestedAt: timestamp('payment_requested_at'),
    tradeNo: text('trade_no'),
    authorizationNo: text('authorization_no'),
    paidAmount: numeric('paid_amount', { precision: 10, scale: 2 }),
    paidAt: timestamp('paid_at'),
    failedAt: timestamp('failed_at'),
    refundStatus: ecpayAttemptRefundStatusEnum('refund_status'),
    refundReason: ecpayAttemptRefundReasonEnum('refund_reason'),
    refundError: text('refund_error'),
    refundedAt: timestamp('refunded_at'),
    refundOperatorId: text('refund_operator_id'),
    refundAlertedAt: timestamp('refund_alerted_at'),
    refundNotifiedAt: timestamp('refund_notified_at'),
    refundCompletedNotifiedAt: timestamp('refund_completed_notified_at'),
    ...timestamps,
  },
  (table) => [index('ecpayPaymentAttempt_orderId_idx').on(table.orderId)],
).enableRLS();

export type EcpayPaymentAttempt = typeof ecpayPaymentAttempt.$inferSelect;
