import {
  type SQL,
  and,
  eq,
  exists,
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

import type { Transaction } from '../attendance/attendance-audit.js';
import { PERSONAL_DATA_RETENTION_MS } from '../common/constants/personal-data.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { auditLog } from '../db/schema/audit.js';
import { invoice } from '../db/schema/invoices.js';
import { orderReview } from '../db/schema/order-reviews.js';
import { ORDER_ENDED_STATUSES, order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { earliestVoidableInvoiceDate } from '../ecpay/utils/refund-plan.js';

import { isEffectiveOrder } from './counted-orders.js';
import { BOARD_AT } from './order-board-window.js';

const PERSONAL_DATA_ERASE_BATCH_SIZE = 1000;

export const personalDataCutoff = (now: Date): Date =>
  new Date(now.getTime() - PERSONAL_DATA_RETENTION_MS);

export const maskedCustomerName = sql`left(${order.customer}->>'name', 1) || '**'`;

// 店員忘記按「已交給客人」的訂單不會自己結束，過了保存期限也要清除
export const isEndedOrder = (now: Date) =>
  or(
    inArray(order.orderStatus, [...ORDER_ENDED_STATUSES]),
    and(
      inArray(order.orderStatus, ['OrderProcessing', 'OrderPickupAvailable']),
      lt(BOARD_AT, utcTimestampParam(personalDataCutoff(now))),
      lt(order.updatedAt, personalDataCutoff(now)),
    ),
  );

export const isGuestPersonalDataExpired = (now: Date) =>
  and(
    isNull(order.userId),
    or(
      and(isEndedOrder(now), lt(order.updatedAt, personalDataCutoff(now))),
      and(
        sql`${order.customer} - 'name' = '{}'::jsonb`,
        sql`${order.customer}->>'name' = ${maskedCustomerName}`,
      ),
    ),
  );

const isPersonalDataErasable = (database: DrizzleDB | Transaction, now: Date) =>
  and(
    isEndedOrder(now),
    or(
      sql`${order.customer} - 'name' <> '{}'::jsonb`,
      sql`${order.customer}->>'name' IS DISTINCT FROM ${maskedCustomerName}`,
      exists(
        database
          .select({ id: orderReview.id })
          .from(orderReview)
          .where(
            and(
              eq(orderReview.orderId, order.id),
              or(isNotNull(orderReview.comment), isNotNull(orderReview.reply)),
            ),
          ),
      ),
    ),
    notExists(
      database
        .select({ id: invoice.id })
        .from(invoice)
        .where(
          and(
            eq(invoice.orderId, order.id),
            or(
              eq(invoice.status, 'issuing'),
              and(
                eq(invoice.status, 'pending'),
                isNotNull(order.paymentDate),
                isEffectiveOrder,
              ),
              and(
                ne(invoice.status, 'voided'),
                gte(invoice.invoiceDate, earliestVoidableInvoiceDate(now)),
              ),
            ),
          ),
        ),
    ),
  );

export const eraseOrderPersonalData = async (
  database: DrizzleDB | Transaction,
  now: Date,
  scope: [SQL, ...SQL[]],
): Promise<number> => {
  const isDue = and(...scope, isPersonalDataErasable(database, now));

  let total = 0;
  for (;;) {
    const erased = await database.transaction(async (tx) => {
      const due = await tx
        .select({ id: order.id })
        .from(order)
        .where(isDue)
        .limit(PERSONAL_DATA_ERASE_BATCH_SIZE)
        .for('update');
      const ids = due.map(({ id }) => id);
      if (!ids.length) return 0;

      await tx
        .update(invoice)
        .set({
          email: sql`(SELECT NULLIF(${order.customer}->>'email', '') FROM ${order} WHERE ${order.id} = ${invoice.orderId})`,
        })
        .where(
          and(
            inArray(invoice.orderId, ids),
            eq(invoice.status, 'issued'),
            isNull(invoice.email),
            isNull(invoice.deemedSaleAmount),
          ),
        );

      const rows = await tx
        .update(order)
        .set({
          customer: sql`jsonb_build_object('name', ${maskedCustomerName})`,
          idempotencyFingerprint: null,
          updatedAt: sql`${order.updatedAt}`,
        })
        .where(inArray(order.id, ids))
        .returning({ id: order.id });

      await tx
        .update(orderReview)
        .set({ comment: null, reply: null })
        .where(inArray(orderReview.orderId, ids));

      await tx
        .update(auditLog)
        .set({
          changes: sql`${auditLog.changes} - 'customer' - 'idempotencyFingerprint'`,
        })
        .where(
          and(
            eq(auditLog.resource, 'order'),
            inArray(
              auditLog.resourceId,
              rows.map(({ id }) => id),
            ),
          ),
        );

      await tx
        .update(auditLog)
        .set({ changes: sql`${auditLog.changes} - 'reply'` })
        .where(
          and(
            eq(auditLog.resource, 'orderReview'),
            inArray(
              auditLog.resourceId,
              tx
                .select({ id: orderReview.id })
                .from(orderReview)
                .where(inArray(orderReview.orderId, ids)),
            ),
          ),
        );

      return rows.length;
    });

    total += erased;
    if (erased < PERSONAL_DATA_ERASE_BATCH_SIZE) return total;
  }
};
