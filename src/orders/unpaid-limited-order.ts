import {
  and,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import { order, orderItem, type Order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { StockSource } from '../inventory/inventory-transactions.service.js';

import {
  servingsByMenuItemId,
  servingsByModifierId,
} from './eligible-quantity.js';
import {
  LIMITED_STOCK_PAYMENT_WINDOW_MS,
  paymentDeadlineOf,
} from './payment-deadline.js';

// 同一位客人保留著限量餐點、還在付款期限內的線上自取訂單
export const findUnpaidLimitedOrder = async (
  db: Pick<DrizzleDB, 'select'>,
  {
    customer,
    sellerId,
    userId,
  }: Pick<Order, 'customer' | 'sellerId' | 'userId'>,
  now = new Date(),
): Promise<{ id: string; paymentDeadline: Date } | null> => {
  const { email, telephone } = customer;
  const rows = await db
    .select({
      createdAt: order.createdAt,
      heldModifierStock: order.heldModifierStock,
      heldOfferStock: order.heldOfferStock,
      id: order.id,
      paymentMethod: order.paymentMethod,
      pickupTime: order.pickupTime,
    })
    .from(order)
    .where(
      and(
        eq(order.sellerId, sellerId),
        eq(order.mode, 'pickup'),
        eq(order.orderStatus, 'OrderPaymentDue'),
        ne(order.paymentMethod, 'Cash'),
        isNull(order.prepaidPlanId),
        gte(
          order.createdAt,
          new Date(now.getTime() - LIMITED_STOCK_PAYMENT_WINDOW_MS),
        ),
        or(isNotNull(order.heldOfferStock), isNotNull(order.heldModifierStock)),
        or(
          userId ? eq(order.userId, userId) : undefined,
          telephone
            ? eq(sql`${order.customer} ->> 'telephone'`, telephone)
            : undefined,
          email
            ? eq(sql`lower(${order.customer} ->> 'email')`, email.toLowerCase())
            : undefined,
          sql`false`,
        ),
      ),
    )
    .orderBy(desc(order.createdAt));

  for (const { id, ...held } of rows) {
    const paymentDeadline = paymentDeadlineOf(held);
    if (paymentDeadline > now) return { id, paymentDeadline };
  }
  return null;
};

export const isHeldByOrder = async (
  db: Pick<DrizzleDB, 'select'>,
  orderId: string,
  source: StockSource,
): Promise<boolean> => {
  const items = await db
    .select({
      addOns: orderItem.addOns,
      menuItemId: orderItem.menuItemId,
      modifiers: orderItem.modifiers,
      orderQuantity: orderItem.orderQuantity,
    })
    .from(orderItem)
    .where(eq(orderItem.orderId, orderId));

  return 'menuItemId' in source
    ? servingsByMenuItemId(
        items.map((item) => ({ ...item, addOns: item.addOns ?? [] })),
      ).has(source.menuItemId)
    : servingsByModifierId(items).has(source.modifierId);
};
