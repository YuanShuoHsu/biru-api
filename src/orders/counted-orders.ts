import {
  type SQL,
  and,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  sql,
} from 'drizzle-orm';
import { order, orderItem, type OrderStatus } from '../db/schema/orders.js';
import { refund, type RefundStatus } from '../db/schema/refunds.js';

import { utcTimestampParam } from '../common/utils/stats-buckets.js';

export const COUNTED_ORDER_STATUSES = [
  'OrderProcessing',
  'OrderPickupAvailable',
  'OrderDelivered',
  'OrderReturned',
] as const satisfies readonly OrderStatus[];

export const isCountedOrder = inArray(order.orderStatus, [
  ...COUNTED_ORDER_STATUSES,
]);

// 員工折扣與開幕前試點餐的訂單不算會員消費：不給點數、不進排行榜，也不算第幾位顧客
export const isMemberSpending = and(
  isNull(order.staffEmployeeId),
  eq(order.isTrial, false),
);

export const isEffectiveOrder = and(
  isCountedOrder,
  ne(order.orderStatus, 'OrderReturned'),
);

// pending 是退刷結果未明，錢可能還沒退出去
export const isConfirmedRefund = inArray(refund.status, [
  'refunded',
  'settling',
  'settled',
] satisfies RefundStatus[]);

// 全額退款要到 settle 才把訂單轉成 OrderReturned，這之間仍是計入狀態
export const isNotFullyRefunded = sql`NOT EXISTS (
  SELECT 1 FROM ${refund}
  WHERE ${and(eq(refund.orderId, order.id), eq(refund.scope, 'full'), isConfirmedRefund)}
)`;

// 舊訂單的 payment_date 可能是 null（當時綠界回調未帶 PaymentDate），退回下單時間
export const COUNTED_AT = sql`COALESCE(${order.paymentDate}, ${order.orderDate})`;

// 銷售依計入時間、退款依退款時間各自歸期，與營收的退款口徑一致；退款列為負份數
export const orderItemMovements = (
  organizationId: string,
  from: Date,
  to?: Date,
): SQL => sql`
  SELECT ${orderItem.id} AS order_item_id, ${orderItem.orderQuantity} AS quantity
  FROM ${orderItem}
  JOIN ${order} ON ${order.id} = ${orderItem.orderId}
  WHERE ${and(
    eq(order.sellerId, organizationId),
    isCountedOrder,
    // 預購券在兌換時才算賣出餐點，購買時不算
    isNull(order.prepaidPlanId),
    gte(COUNTED_AT, utcTimestampParam(from)),
    to && lt(COUNTED_AT, utcTimestampParam(to)),
  )}
  UNION ALL
  SELECT refunded_item.value ->> 'orderItemId', -(refunded_item.value ->> 'quantity')::int
  FROM ${refund}
  JOIN ${order} ON ${order.id} = ${refund.orderId}
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(${refund.items}, '[]'::jsonb)) AS refunded_item
  WHERE ${and(
    eq(order.sellerId, organizationId),
    isConfirmedRefund,
    isNull(order.prepaidPlanId),
    gte(refund.createdAt, utcTimestampParam(from)),
    to && lt(refund.createdAt, utcTimestampParam(to)),
  )}
`;
