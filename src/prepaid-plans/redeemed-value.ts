import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { order, orderItem } from '../db/schema/orders.js';
import { prepaidTicket } from '../db/schema/prepaid-plans.js';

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
