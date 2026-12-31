import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { order, orderItem } from '../db/schema/orders.js';
import { prepaidTicket } from '../db/schema/prepaid-plans.js';

// 用券訂單目前仍用掉的付費券售價；退款歸還的券不算
export const heldPrepaidValue = (): SQL => {
  const purchaseItem = alias(orderItem, 'purchase_item');
  return sql`CASE WHEN ${gt(order.prepaidValue, '0')} THEN (
    SELECT COALESCE(SUM(${purchaseItem.unitPrice}), 0)
    FROM ${orderItem}
    JOIN ${prepaidTicket} ON ${eq(prepaidTicket.redemptionItemId, orderItem.id)}
    JOIN ${orderItem} AS ${sql.identifier('purchase_item')} ON ${eq(purchaseItem.orderId, prepaidTicket.orderId)}
    WHERE ${and(
      eq(orderItem.orderId, order.id),
      ne(prepaidTicket.type, 'gift'),
      isNull(prepaidTicket.reversalRequestedAt),
    )}
  ) ELSE 0 END`;
};

// 券由品牌販售，營收在兌換時以付費券的售價計入兌換的門市；贈送的券沒有收入。
// 核銷隔天才取消的，原本的券仍是已核銷，補發新券的時間就是扣回的時間
export const redeemedValueMovements = (
  organizationIds: string[],
  since: Date,
  until: Date,
): SQL => {
  const purchaseItem = alias(orderItem, 'purchase_item');
  const replacement = alias(prepaidTicket, 'replacement');
  const within = (
    at: typeof prepaidTicket.redeemedAt | typeof replacement.createdAt,
  ) =>
    and(
      ne(prepaidTicket.type, 'gift'),
      isNotNull(prepaidTicket.redeemedAt),
      inArray(order.sellerId, organizationIds),
      gte(at, utcTimestampParam(since)),
      lt(at, utcTimestampParam(until)),
    );
  const tickets = sql`${prepaidTicket}
    JOIN ${orderItem} AS ${sql.identifier('purchase_item')} ON ${eq(purchaseItem.orderId, prepaidTicket.orderId)}
    JOIN ${orderItem} ON ${eq(orderItem.id, prepaidTicket.redemptionItemId)}
    JOIN ${order} ON ${eq(order.id, orderItem.orderId)}`;

  return sql`
    SELECT ${orderItem.id} AS order_item_id, ${prepaidTicket.redeemedAt} AS at, ${purchaseItem.unitPrice} AS redeemed, 0 AS reversed
    FROM ${tickets}
    WHERE ${within(prepaidTicket.redeemedAt)}
    UNION ALL
    SELECT ${orderItem.id}, ${replacement.createdAt}, 0, ${purchaseItem.unitPrice}
    FROM ${tickets}
    JOIN ${prepaidTicket} AS ${sql.identifier('replacement')} ON ${eq(replacement.replacesTicketId, prepaidTicket.id)}
    WHERE ${within(replacement.createdAt)}
  `;
};
