import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';

import { inventoryLot, inventoryTransaction } from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const sameLotsCondition = async (
  db: Pick<DrizzleDB, 'select'>,
  ingredientId: string,
  lotId: string,
): Promise<SQL | undefined> => {
  const [target] = await db
    .select({
      supplierLotNumber: inventoryTransaction.supplierLotNumber,
      transactionId: inventoryLot.transactionId,
    })
    .from(inventoryLot)
    .leftJoin(
      inventoryTransaction,
      eq(inventoryTransaction.id, inventoryLot.transactionId),
    )
    .where(
      and(
        eq(inventoryLot.id, lotId),
        eq(inventoryLot.ingredientId, ingredientId),
      ),
    );
  if (!target) return undefined;
  const { supplierLotNumber, transactionId } = target;

  return and(
    eq(inventoryLot.ingredientId, ingredientId),
    or(
      eq(inventoryLot.id, lotId),
      transactionId ? eq(inventoryLot.transactionId, transactionId) : undefined,
      supplierLotNumber
        ? inArray(
            inventoryLot.transactionId,
            db
              .select({ id: inventoryTransaction.id })
              .from(inventoryTransaction)
              .where(
                and(
                  eq(inventoryTransaction.ingredientId, ingredientId),
                  sql`upper(${inventoryTransaction.supplierLotNumber}) = upper(${supplierLotNumber})`,
                ),
              ),
          )
        : undefined,
    ),
  );
};
