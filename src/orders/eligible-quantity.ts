import { and, eq, gte, inArray, notInArray, sql, type SQL } from 'drizzle-orm';

import { order, orderItem } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { loadBusinessDay } from '../inventory/offer-daily-limit.js';

import { badRequestError } from './order-errors.js';

export interface EligibleQuantityLimit {
  maxValue: number;
  name: string;
}

export const servingsByMenuItemId = (
  items: {
    addOns: { menuItemId: string }[];
    menuItemId: string;
    orderQuantity: number;
  }[],
): Map<string, number> => {
  const servings = new Map<string, number>();
  for (const { addOns, menuItemId, orderQuantity } of items)
    for (const id of [menuItemId, ...addOns.map((addOn) => addOn.menuItemId)])
      servings.set(id, (servings.get(id) ?? 0) + orderQuantity);
  return servings;
};

type ModifierServing = { modifiers?: { modifierId: string }[] | null };

export const servingsByModifierId = (
  items: (ModifierServing & {
    addOns?: ModifierServing[] | null;
    orderQuantity: number;
  })[],
): Map<string, number> => {
  const servings = new Map<string, number>();
  for (const { addOns, modifiers, orderQuantity } of items)
    for (const { modifierId } of [
      ...(modifiers ?? []),
      ...(addOns ?? []).flatMap((addOn) => addOn.modifiers ?? []),
    ])
      servings.set(modifierId, (servings.get(modifierId) ?? 0) + orderQuantity);
  return servings;
};

const purchasedTodayOf = async (
  db: Pick<DrizzleDB, 'execute' | 'select'>,
  organizationId: string,
  userId: string,
  ids: string[],
  entries: SQL,
): Promise<Map<string, number>> => {
  if (!ids.length) return new Map();

  const now = Date.now();
  const todayStart = (await loadBusinessDay(db, organizationId, now)).startOf(
    now,
  );

  const { rows } = await db.execute<{ id: string; quantity: number }>(
    sql`
      SELECT entry.id, SUM(${orderItem.orderQuantity})::int AS quantity
      FROM ${orderItem}
      JOIN ${order} ON ${order.id} = ${orderItem.orderId}
      CROSS JOIN LATERAL (${entries}) AS entry(id)
      WHERE ${and(
        eq(order.sellerId, organizationId),
        eq(order.userId, userId),
        gte(order.createdAt, todayStart),
        notInArray(order.orderStatus, [
          'OrderCancelled',
          'OrderProblem',
          'OrderReturned',
        ]),
        inArray(sql`entry.id`, ids),
      )}
      GROUP BY entry.id
    `,
  );

  return new Map(rows.map(({ id, quantity }) => [id, quantity]));
};

export const purchasedToday = (
  db: Pick<DrizzleDB, 'execute' | 'select'>,
  organizationId: string,
  userId: string,
  menuItemIds: string[],
): Promise<Map<string, number>> =>
  purchasedTodayOf(
    db,
    organizationId,
    userId,
    menuItemIds,
    sql`
      SELECT ${orderItem.menuItemId}
      UNION ALL
      SELECT add_on.value ->> 'menuItemId'
      FROM jsonb_array_elements(COALESCE(${orderItem.addOns}, '[]'::jsonb)) AS add_on
    `,
  );

export const modifiersPurchasedToday = (
  db: Pick<DrizzleDB, 'execute' | 'select'>,
  organizationId: string,
  userId: string,
  modifierIds: string[],
): Promise<Map<string, number>> =>
  purchasedTodayOf(
    db,
    organizationId,
    userId,
    modifierIds,
    sql`
      SELECT item_modifier.value ->> 'modifierId'
      FROM jsonb_array_elements(COALESCE(${orderItem.modifiers}, '[]'::jsonb)) AS item_modifier
      UNION ALL
      SELECT add_on_modifier.value ->> 'modifierId'
      FROM jsonb_array_elements(COALESCE(${orderItem.addOns}, '[]'::jsonb)) AS add_on,
        jsonb_array_elements(COALESCE(add_on.value -> 'modifiers', '[]'::jsonb)) AS add_on_modifier
    `,
  );

export const assertEligibleQuantities = (
  limits: Map<string, EligibleQuantityLimit>,
  servings: Map<string, number>,
  purchased?: Map<string, number>,
): void => {
  for (const [id, { maxValue, name }] of limits) {
    const quantity = servings.get(id) ?? 0;
    if (!purchased) {
      if (quantity > maxValue)
        throw badRequestError('eligibleQuantityExceeded', { maxValue, name });
      continue;
    }

    const bought = purchased.get(id) ?? 0;
    if (bought + quantity > maxValue)
      throw badRequestError('memberEligibleQuantityExceeded', {
        maxValue,
        name,
        purchased: bought,
        remaining: Math.max(0, maxValue - bought),
      });
  }
};
