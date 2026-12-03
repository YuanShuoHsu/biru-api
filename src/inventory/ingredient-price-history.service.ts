import { Inject, Injectable } from '@nestjs/common';

import { randomUUID } from 'crypto';
import { count, desc, eq, getTableColumns } from 'drizzle-orm';

import {
  ingredient,
  ingredientPriceHistory,
  supplier,
  type Ingredient,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import { IngredientPriceHistoryQueryDto } from './dto/ingredient-price-history-query.dto.js';
import { IngredientPriceHistoryListResponseDto } from './dto/ingredient-price-history-response.dto.js';
import { notFoundError } from './inventory-errors.js';
import { baseQuantityOf, pricingOf } from './pricing.js';

type Tx = Pick<DrizzleDB, 'insert' | 'select'>;

type Quote = Pick<
  Ingredient,
  'eligibleQuantity' | 'eligibleQuantityUnitCode' | 'price'
>;

const unitPriceOfQuote = (quote: Quote): number | null => {
  const baseQuantity = baseQuantityOf(quote);

  return quote.price != null && baseQuantity
    ? Number(quote.price) / baseQuantity
    : null;
};

const sameUnitPrice = (a: number | null, b: number | null): boolean =>
  a === b ||
  (a != null && b != null && Math.abs(a - b) <= 1e-9 * Math.max(a, b));

@Injectable()
export class IngredientPriceHistoryService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async record(tx: Tx, row: Ingredient, createdBy?: string): Promise<void> {
    const { eligibleQuantity, eligibleQuantityUnitCode, price } = row;
    if (
      row.recipeId != null ||
      price == null ||
      eligibleQuantity == null ||
      eligibleQuantityUnitCode == null
    )
      return;

    const [latest] = await tx
      .select({
        eligibleQuantity: ingredientPriceHistory.eligibleQuantity,
        eligibleQuantityUnitCode:
          ingredientPriceHistory.eligibleQuantityUnitCode,
        price: ingredientPriceHistory.price,
        supplierId: ingredientPriceHistory.supplierId,
      })
      .from(ingredientPriceHistory)
      .where(eq(ingredientPriceHistory.ingredientId, row.id))
      .orderBy(
        desc(ingredientPriceHistory.createdAt),
        desc(ingredientPriceHistory.id),
      )
      .limit(1);
    if (
      latest &&
      latest.supplierId === row.supplierId &&
      sameUnitPrice(unitPriceOfQuote(latest), unitPriceOfQuote(row))
    )
      return;

    await tx.insert(ingredientPriceHistory).values({
      id: randomUUID(),
      ingredientId: row.id,
      price,
      eligibleQuantity,
      eligibleQuantityUnitCode,
      supplierId: row.supplierId,
      createdBy: createdBy ?? null,
    });
  }

  async findAll(
    ingredientId: string,
    { limit = 10, offset = 0 }: IngredientPriceHistoryQueryDto = {},
  ): Promise<IngredientPriceHistoryListResponseDto> {
    const [found] = await this.db
      .select({ priceCurrency: organization.currency })
      .from(ingredient)
      .innerJoin(organization, eq(organization.id, ingredient.organizationId))
      .where(eq(ingredient.id, ingredientId));
    if (!found) throw notFoundError('ingredientNotFound');

    const where = eq(ingredientPriceHistory.ingredientId, ingredientId);
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({
          ...getTableColumns(ingredientPriceHistory),
          supplierName: supplier.name,
          createdByName: user.name,
          createdByEmail: user.email,
        })
        .from(ingredientPriceHistory)
        .leftJoin(supplier, eq(supplier.id, ingredientPriceHistory.supplierId))
        .leftJoin(user, eq(user.id, ingredientPriceHistory.createdBy))
        .where(where)
        .orderBy(
          desc(ingredientPriceHistory.createdAt),
          desc(ingredientPriceHistory.id),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(ingredientPriceHistory)
        .where(where),
    ]);

    return {
      data: rows.map((row) => ({
        id: row.id,
        price: row.price,
        priceCurrency: found.priceCurrency,
        ...pricingOf(row, unitPriceOfQuote(row)),
        supplierId: row.supplierId,
        supplierName: row.supplierName,
        createdAt: row.createdAt,
        createdBy: row.createdBy,
        createdByName: row.createdByName,
        createdByEmail: row.createdByEmail,
      })),
      total,
    };
  }
}
