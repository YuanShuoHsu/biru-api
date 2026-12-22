import { Inject, Injectable } from '@nestjs/common';

import { randomUUID } from 'crypto';
import { and, count, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { BUSINESS_TAX_RATE } from '../common/constants/business-tax.js';
import { roundMoney } from '../common/utils/money.js';
import type { LocalizedText } from '../db/schema/enums.js';

import {
  ingredient,
  ingredientPriceHistory,
  recipeIngredient,
  supplier,
  type Ingredient,
} from '../db/schema/inventory.js';
import { catalogItem, catalogModifier } from '../db/schema/catalog.js';
import { menu, menuItem, modifier } from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import { IngredientPriceHistoryQueryDto } from './dto/ingredient-price-history-query.dto.js';
import { IngredientPriceHistoryListResponseDto } from './dto/ingredient-price-history-response.dto.js';
import { IngredientPriceImpactResponseDto } from './dto/ingredient-price-impact-response.dto.js';
import { notFoundError } from './inventory-errors.js';
import {
  baseQuantityOf,
  menuItemPriceSql,
  pricingOf,
  recipeCostSql,
  type UnitPriceOverride,
} from './pricing.js';

type Tx = Pick<DrizzleDB, 'insert' | 'select'>;

type Quote = Pick<
  Ingredient,
  'eligibleQuantity' | 'eligibleQuantityUnitCode' | 'price'
>;

export const unitPriceOfQuote = (quote: Quote): number | null => {
  const baseQuantity = baseQuantityOf(quote);

  return quote.price != null && baseQuantity
    ? Number(quote.price) / baseQuantity
    : null;
};

const roundRate = (rate: number) => Math.round(rate * 10000) / 10000;

export const unitPriceChangeRate = (
  before: number | null,
  after: number | null,
): number | null =>
  before && after !== null ? roundRate(after / before - 1) : null;

const numberOrNull = (value: string | null) =>
  value === null ? null : Number(value);

const costRateOf = (cost: number | null, price: number | null) =>
  cost === null || price === null || price <= 0
    ? null
    : roundRate(cost / (price / (1 + BUSINESS_TAX_RATE)));

const overrideOf = (
  ingredientId: string,
  quote: Quote & { uniformInvoice: boolean | null },
): UnitPriceOverride => {
  const unitPrice = unitPriceOfQuote(quote);

  return {
    ingredientId,
    unitPrice,
    netUnitPrice:
      unitPrice === null
        ? null
        : unitPrice / (quote.uniformInvoice ? 1 + BUSINESS_TAX_RATE : 1),
  };
};

const selectedHistory = alias(ingredientPriceHistory, 'selected_price_history');
const usageLine = alias(recipeIngredient, 'usage_line');
const usedIngredient = alias(ingredient, 'used_ingredient');
const sourceLine = alias(recipeIngredient, 'usage_source_line');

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

  async impact(
    ingredientId: string,
    historyId: string,
  ): Promise<IngredientPriceImpactResponseDto> {
    const quote = {
      id: ingredientPriceHistory.id,
      price: ingredientPriceHistory.price,
      eligibleQuantity: ingredientPriceHistory.eligibleQuantity,
      eligibleQuantityUnitCode: ingredientPriceHistory.eligibleQuantityUnitCode,
      uniformInvoice: supplier.uniformInvoice,
    };
    const ofIngredient = eq(ingredientPriceHistory.ingredientId, ingredientId);

    const [[current], [previous]] = await Promise.all([
      this.db
        .select({
          ...quote,
          organizationId: ingredient.organizationId,
          currency: organization.currency,
        })
        .from(ingredientPriceHistory)
        .innerJoin(
          ingredient,
          eq(ingredient.id, ingredientPriceHistory.ingredientId),
        )
        .innerJoin(organization, eq(organization.id, ingredient.organizationId))
        .leftJoin(supplier, eq(supplier.id, ingredientPriceHistory.supplierId))
        .where(and(eq(ingredientPriceHistory.id, historyId), ofIngredient)),
      this.db
        .select(quote)
        .from(ingredientPriceHistory)
        .leftJoin(supplier, eq(supplier.id, ingredientPriceHistory.supplierId))
        .where(
          and(
            ofIngredient,
            sql`(${ingredientPriceHistory.createdAt}, ${ingredientPriceHistory.id}) < (
              SELECT ${selectedHistory.createdAt}, ${selectedHistory.id}
              FROM ${ingredientPriceHistory} AS ${selectedHistory}
              WHERE ${selectedHistory.id} = ${historyId}
            )`,
          ),
        )
        .orderBy(
          desc(ingredientPriceHistory.createdAt),
          desc(ingredientPriceHistory.id),
        )
        .limit(1),
    ]);
    if (!current) throw notFoundError('priceHistoryNotFound');

    const after = overrideOf(ingredientId, current);
    const before = previous && overrideOf(ingredientId, previous);

    const { rows } = await this.db.execute<{
      type: 'menuItem' | 'modifier';
      id: string;
      name: LocalizedText;
      menuId: string;
      menuName: LocalizedText;
      price: string | null;
      costBefore: string | null;
      costAfter: string | null;
    }>(sql`
      WITH after_cost AS (${recipeCostSql(current.organizationId, after)})
      ${before ? sql`, before_cost AS (${recipeCostSql(current.organizationId, before)})` : sql``}
      SELECT
        CASE WHEN after_cost.menu_item_id IS NOT NULL THEN 'menuItem' ELSE 'modifier' END AS type,
        COALESCE(after_cost.menu_item_id, ${modifier.catalogModifierId}, after_cost.modifier_id) AS id,
        COALESCE(${catalogItem.name}, ${catalogModifier.displayName}) AS name,
        ${menu.id} AS "menuId",
        ${menu.name} AS "menuName",
        (CASE WHEN after_cost.menu_item_id IS NOT NULL
          THEN ${menuItemPriceSql(menuItem.id)}
          ELSE COALESCE(${modifier.priceAdjustment}, ${catalogModifier.priceAdjustment})
        END)::text AS price,
        ${before ? sql`before_cost.cost::text` : sql`NULL`} AS "costBefore",
        after_cost.cost::text AS "costAfter"
      FROM after_cost
      ${before ? sql`JOIN before_cost ON before_cost.recipe_id = after_cost.recipe_id` : sql``}
      LEFT JOIN ${menuItem} ON ${menuItem.id} = after_cost.menu_item_id
      LEFT JOIN ${catalogItem} ON ${catalogItem.id} = ${menuItem.catalogItemId}
      LEFT JOIN ${modifier} ON ${modifier.id} = after_cost.modifier_id
      LEFT JOIN ${catalogModifier} ON ${catalogModifier.id} = ${modifier.catalogModifierId}
      JOIN ${menu} ON ${menu.id} = COALESCE(${menuItem.menuId}, ${modifier.menuId})
      WHERE COALESCE(${catalogItem.id}, ${catalogModifier.id}) IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM ${recipeIngredient} AS ${usageLine}
          JOIN ${ingredient} AS ${usedIngredient} ON ${usedIngredient.id} = ${usageLine.ingredientId}
          WHERE ${usageLine.recipeId} = after_cost.recipe_id
            AND (${usageLine.ingredientId} = ${ingredientId} OR EXISTS (
              SELECT 1 FROM ${recipeIngredient} AS ${sourceLine}
              WHERE ${sourceLine.recipeId} = ${usedIngredient.recipeId}
                AND ${sourceLine.ingredientId} = ${ingredientId}
            ))
        )
      ORDER BY after_cost.modifier_id IS NOT NULL, after_cost.cost DESC NULLS LAST, after_cost.recipe_id
    `);

    const unitPriceBefore = before?.unitPrice ?? null;
    const unitPriceAfter = after.unitPrice;

    return {
      historyId,
      previousHistoryId: previous?.id ?? null,
      currency: current.currency,
      unitPriceBefore,
      unitPriceAfter,
      changeRate: unitPriceChangeRate(unitPriceBefore, unitPriceAfter),
      items: rows.map((row) => {
        const price = numberOrNull(row.price);
        const costBefore = numberOrNull(row.costBefore);
        const costAfter = numberOrNull(row.costAfter);

        return {
          type: row.type,
          id: row.id,
          name: row.name,
          menuId: row.menuId,
          menuName: row.menuName,
          price,
          costBefore: costBefore === null ? null : roundMoney(costBefore),
          costAfter: costAfter === null ? null : roundMoney(costAfter),
          costRateBefore: costRateOf(costBefore, price),
          costRateAfter: costRateOf(costAfter, price),
        };
      }),
    };
  }
}
