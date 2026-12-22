import { and, asc, eq, gte, isNull, lt, type SQL, sql } from 'drizzle-orm';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import type { LocalizedText } from '../db/schema/enums.js';
import {
  type UnitCode,
  ingredient,
  inventoryLot,
  inventoryTransaction,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { inOpenStore } from './low-stock.js';

export type ExpiringIngredient = {
  organizationId: string;
  name: LocalizedText;
  quantity: number;
  unitCode: UnitCode;
};

type Row = ExpiringIngredient & { ingredientId: string; sortOrder: number };

const ingredientColumns = {
  ingredientId: ingredient.id,
  organizationId: ingredient.organizationId,
  name: ingredient.name,
  unitCode: ingredient.unitCode,
  sortOrder: ingredient.sortOrder,
};

const sumByIngredient = (rows: Row[]): ExpiringIngredient[] =>
  [
    ...rows
      .reduce((byId, row) => {
        const summed = byId.get(row.ingredientId);
        byId.set(
          row.ingredientId,
          summed
            ? { ...summed, quantity: summed.quantity + row.quantity }
            : row,
        );
        return byId;
      }, new Map<string, Row>())
      .values(),
  ]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(({ organizationId, name, quantity, unitCode }) => ({
      organizationId,
      name,
      quantity,
      unitCode,
    }));

export const findExpiringIngredients = async (
  db: DrizzleDB,
  now: Date,
): Promise<{
  expiringToday: ExpiringIngredient[];
  expired: ExpiringIngredient[];
}> => {
  const today = platformDateString(now);
  const remainingLots = (expiresOn: SQL | undefined) =>
    db
      .select({
        ...ingredientColumns,
        quantity: sql<string>`sum(${inventoryLot.remaining})`,
      })
      .from(inventoryLot)
      .innerJoin(ingredient, eq(ingredient.id, inventoryLot.ingredientId))
      .where(
        and(
          expiresOn,
          sql`${inventoryLot.remaining} > 0`,
          eq(ingredient.unlimitedStock, false),
          inOpenStore(db),
        ),
      )
      .groupBy(ingredient.id)
      .orderBy(asc(ingredient.id));

  const [expiringToday, unwasted, wasted] = await Promise.all([
    remainingLots(eq(inventoryLot.expiresOn, today)),
    remainingLots(lt(inventoryLot.expiresOn, today)),
    db
      .select({
        ...ingredientColumns,
        quantity: sql<string>`-sum(${inventoryTransaction.quantity})`,
      })
      .from(inventoryTransaction)
      .innerJoin(
        ingredient,
        eq(ingredient.id, inventoryTransaction.ingredientId),
      )
      .where(
        and(
          eq(inventoryTransaction.wasteReason, 'expired'),
          isNull(inventoryTransaction.createdBy),
          gte(
            inventoryTransaction.createdAt,
            utcTimestampParam(new Date(now.getTime() - DAY_MS)),
          ),
          lt(inventoryTransaction.createdAt, utcTimestampParam(now)),
          eq(ingredient.unlimitedStock, false),
          inOpenStore(db),
        ),
      )
      .groupBy(ingredient.id)
      .orderBy(asc(ingredient.id)),
  ]);

  const toRows = (rows: (Omit<Row, 'quantity'> & { quantity: string })[]) =>
    rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));

  return {
    expiringToday: sumByIngredient(toRows(expiringToday)),
    expired: sumByIngredient(toRows([...unwasted, ...wasted])),
  };
};
