import { eq, sql } from 'drizzle-orm';

import {
  ingredient,
  inventoryReceipt,
  inventoryTransaction,
  purchaseOrderItem,
  type PurchaseOrderStatus,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { QUANTITY_TOLERANCE } from './menu-stock.service.js';
import { baseQuantityOf } from './pricing.js';

type Reader = Pick<DrizzleDB, 'select'>;

export const RECEIVABLE_STATUSES: readonly PurchaseOrderStatus[] = [
  'submitted',
  'partiallyReceived',
];

export const receivedQuantitiesOf = (db: Reader, purchaseOrderId: string) =>
  db
    .select({
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      unitCode: ingredient.unitCode,
      receivedQuantity: sql<string>`sum(${inventoryTransaction.quantity})`,
    })
    .from(inventoryTransaction)
    .innerJoin(
      inventoryReceipt,
      eq(inventoryReceipt.id, inventoryTransaction.receiptId),
    )
    .innerJoin(ingredient, eq(ingredient.id, inventoryTransaction.ingredientId))
    .where(eq(inventoryReceipt.purchaseOrderId, purchaseOrderId))
    .groupBy(ingredient.id);

export const receivedStatusOf = async (
  db: Reader,
  purchaseOrderId: string,
): Promise<PurchaseOrderStatus> => {
  const items = await db
    .select({
      eligibleQuantity: purchaseOrderItem.eligibleQuantity,
      eligibleQuantityUnitCode: purchaseOrderItem.eligibleQuantityUnitCode,
      ingredientId: purchaseOrderItem.ingredientId,
      quantity: purchaseOrderItem.quantity,
    })
    .from(purchaseOrderItem)
    .where(eq(purchaseOrderItem.purchaseOrderId, purchaseOrderId));
  const received = await receivedQuantitiesOf(db, purchaseOrderId);

  return items.every(
    (item) =>
      Number(
        received.find(({ ingredientId }) => ingredientId === item.ingredientId)
          ?.receivedQuantity ?? 0,
      ) >=
      Number((Number(item.quantity) * baseQuantityOf(item)!).toFixed(3)) -
        QUANTITY_TOLERANCE,
  )
    ? 'received'
    : 'partiallyReceived';
};
