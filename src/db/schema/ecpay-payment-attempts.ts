import {
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { order } from './orders.js';

export const ecpayIntegrationEnum = pgEnum('ecpay_integration', [
  'aio',
  'embedded',
]);
export type EcpayIntegration = (typeof ecpayIntegrationEnum.enumValues)[number];

export const ecpayPaymentAttempt = pgTable(
  'ecpay_payment_attempt',
  {
    merchantTradeNo: text('merchant_trade_no').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'cascade' }),
    integration: ecpayIntegrationEnum('integration').notNull(),
    returnUrl: text('return_url'),
    chargeFee: numeric('charge_fee', { precision: 10, scale: 2 }),
    paymentRequestedAt: timestamp('payment_requested_at'),
    ...timestamps,
  },
  (table) => [index('ecpayPaymentAttempt_orderId_idx').on(table.orderId)],
).enableRLS();

export type EcpayPaymentAttempt = typeof ecpayPaymentAttempt.$inferSelect;
