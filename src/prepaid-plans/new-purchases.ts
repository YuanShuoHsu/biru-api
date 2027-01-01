import { and, eq, exists, gt, isNotNull, isNull, type SQL } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { prepaidPurchase, prepaidTicket } from '../db/schema/prepaid-plans.js';

import { REDEEMABLE_TICKET } from './prepaid-redemptions.js';

export const isNewPurchase = (viewedAt: Date | null): SQL =>
  and(
    isNull(prepaidPurchase.refundId),
    viewedAt
      ? gt(prepaidPurchase.issuedAt, viewedAt)
      : isNotNull(prepaidPurchase.issuedAt),
    exists(
      new QueryBuilder()
        .select({ id: prepaidTicket.id })
        .from(prepaidTicket)
        .where(
          and(
            eq(prepaidTicket.orderId, prepaidPurchase.orderId),
            REDEEMABLE_TICKET,
          ),
        ),
    ),
  )!;
