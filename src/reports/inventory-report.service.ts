import { Inject, Injectable } from '@nestjs/common';

import { type SQL, and, eq, gte, lt, not, or, sql } from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import type { LocalizedText } from '../db/schema/enums.js';
import {
  ingredient,
  inventoryLot,
  inventoryTransaction,
  recipe,
  recipeIngredient,
  type UnitCode,
  type WasteReason,
} from '../db/schema/inventory.js';
import { orderItem } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { itemPackagingSql } from '../inventory/takeaway-packaging.js';
import { isTransferIn } from '../inventory/transfer-sql.js';
import { localize } from '../menus/menus-public.service.js';
import { storeModifiersSql } from '../menus/store-modifier-sql.js';

import {
  INVENTORY_REPORT_ENUM_FILTER_FIELDS,
  INVENTORY_REPORT_NUMBER_FILTER_FIELDS,
  INVENTORY_REPORT_STRING_FILTER_FIELDS,
  type InventoryReportPageQueryDto,
  type InventoryReportResponseDto,
} from './dto/inventory-report.dto.js';
import { numberOrNull, pageReportRows } from './report-paging.js';
import { parseReportRange } from './report-range.js';

@Injectable()
export class InventoryReportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getInventoryReport(
    organizationId: string,
    query: InventoryReportPageQueryDto,
    canReadPurchasing = true,
  ): Promise<InventoryReportResponseDto> {
    const { since, until } = parseReportRange(query);
    const lang = toLanguage(I18nContext.current()?.lang);

    const inPeriod = and(
      gte(inventoryTransaction.createdAt, utcTimestampParam(since)),
      lt(inventoryTransaction.createdAt, utcTimestampParam(until)),
    );
    const isOrder = sql`${inventoryTransaction.orderId} IS NOT NULL`;
    const isBatch = sql`${inventoryTransaction.productionBatchId} IS NOT NULL`;
    const isWaste = sql`${inventoryTransaction.wasteReason} IS NOT NULL`;
    const isReceipt = sql`${inventoryTransaction.receiptId} IS NOT NULL`;
    const isTransfer = sql`${inventoryTransaction.transferItemId} IS NOT NULL AND NOT ${isWaste}`;
    const isCount = sql`NOT ${isOrder} AND NOT ${isBatch} AND NOT ${isWaste} AND NOT ${isReceipt} AND ${inventoryTransaction.transferItemId} IS NULL`;
    const notOpening = sql`NOT (${inventoryTransaction.openingStock} AND ${inPeriod})`;
    const quantity = inventoryTransaction.quantity;
    const unitCost = inventoryTransaction.unitCost;

    const round = (value: SQL) => sql`ROUND(${value}, 3)`;
    const movement = (column: string) =>
      sql`COALESCE(movement.${sql.raw(column)}, 0)`;
    const onHand = sql`${ingredient.inventoryLevel} + COALESCE((
      SELECT SUM(${inventoryLot.heldQuantity}) FROM ${inventoryLot}
      WHERE ${eq(inventoryLot.ingredientId, ingredient.id)}
    ), 0)`;
    const opening = sql`${onHand} - ${movement('since_now')}`;
    const closing = sql`${onHand} - ${movement('until_now')}`;
    const actualConsumption = round(
      sql`${movement('consumed')} - ${movement('adjusted')}`,
    );
    const theoreticalConsumption = round(
      sql`COALESCE(theoretical.consumption, 0) + ${movement('batch_consumed')}`,
    );

    const [{ rows }, wasteByReason] = await Promise.all([
      this.db.execute<{
        ingredientId: string;
        name: LocalizedText;
        unitCode: UnitCode;
        opening: string;
        received: string;
        transferredIn: string;
        transferredOut: string;
        consumed: string;
        wasted: string;
        wastedCost: string | null;
        adjusted: string;
        closing: string;
        theoreticalConsumption: string;
        actualConsumption: string;
        variance: string;
      }>(sql`
      WITH movement AS (
        SELECT
          ${inventoryTransaction.ingredientId} AS ingredient_id,
          SUM(${quantity}) FILTER (WHERE ${notOpening}) AS since_now,
          SUM(${quantity}) FILTER (WHERE ${inventoryTransaction.createdAt} >= ${utcTimestampParam(until)}) AS until_now,
          SUM(${quantity}) FILTER (WHERE ${and(inPeriod, sql`${quantity} > 0`, or(isReceipt, isBatch))}) AS received,
          SUM(${quantity}) FILTER (WHERE ${and(inPeriod, isTransfer, isTransferIn)}) AS transferred_in,
          -SUM(${quantity}) FILTER (WHERE ${and(inPeriod, isTransfer, not(isTransferIn))}) AS transferred_out,
          SUM(${quantity}) FILTER (WHERE ${and(inPeriod, isCount, notOpening)}) AS adjusted,
          -SUM(${quantity}) FILTER (WHERE ${and(inPeriod, isWaste)}) AS wasted,
          -SUM(${quantity} * ${unitCost}) FILTER (WHERE ${and(inPeriod, isWaste)}) AS wasted_cost,
          COUNT(*) FILTER (WHERE ${and(inPeriod, isWaste, sql`${unitCost} IS NULL`)}) AS unpriced_waste,
          -SUM(${quantity}) FILTER (WHERE ${and(inPeriod, or(isOrder, and(isBatch, sql`${quantity} < 0`)))}) AS consumed,
          -SUM(${quantity}) FILTER (WHERE ${and(inPeriod, isBatch, sql`${quantity} < 0`)}) AS batch_consumed
        FROM ${inventoryTransaction}
        WHERE ${and(
          eq(inventoryTransaction.organizationId, organizationId),
          eq(inventoryTransaction.lotHold, false),
          gte(inventoryTransaction.createdAt, utcTimestampParam(since)),
        )}
        GROUP BY 1
      ),
      deduction AS (
        SELECT order_id, MAX(deductions) - MAX(restores) AS times
        FROM (
          SELECT
            ${inventoryTransaction.orderId} AS order_id,
            COUNT(*) FILTER (WHERE ${quantity} < 0) AS deductions,
            COUNT(*) FILTER (WHERE ${quantity} > 0) AS restores
          FROM ${inventoryTransaction}
          WHERE ${and(
            eq(inventoryTransaction.organizationId, organizationId),
            inPeriod,
            isOrder,
          )}
          GROUP BY 1, ${inventoryTransaction.ingredientId}
        ) AS per_ingredient
        GROUP BY 1
      ),
      sold AS (
        SELECT entry.menu_item_id, entry.modifier_id, entry.packaging_recipe_id, SUM(${orderItem.orderQuantity} * deduction.times) AS servings
        FROM deduction
        JOIN ${orderItem} ON ${orderItem.orderId} = deduction.order_id
        CROSS JOIN LATERAL (
          SELECT ${orderItem.menuItemId}, NULL, NULL
          UNION ALL
          SELECT add_on.value ->> 'menuItemId', NULL, NULL
          FROM jsonb_array_elements(COALESCE(${orderItem.addOns}, '[]'::jsonb)) AS add_on
          UNION ALL
          SELECT NULL, modifier.value ->> 'modifierId', NULL
          FROM jsonb_array_elements(COALESCE(${orderItem.modifiers}, '[]'::jsonb)) AS modifier
          UNION ALL
          SELECT NULL, add_on_modifier.value ->> 'modifierId', NULL
          FROM jsonb_array_elements(COALESCE(${orderItem.addOns}, '[]'::jsonb)) AS add_on
          CROSS JOIN jsonb_array_elements(COALESCE(add_on.value -> 'modifiers', '[]'::jsonb)) AS add_on_modifier
          UNION ALL
          SELECT NULL, NULL, packaging.recipe_id
          FROM (${itemPackagingSql(organizationId, {
            addOns: sql`${orderItem.addOns}`,
            cupSeal: sql`${orderItem.cupSeal}`,
            menuItemId: sql`${orderItem.menuItemId}`,
            modifiers: sql`${orderItem.modifiers}`,
            servingTemperatureLevel: sql`${orderItem.servingTemperatureLevel}`,
          })}) AS packaging
        ) AS entry(menu_item_id, modifier_id, packaging_recipe_id)
        GROUP BY 1, 2, 3
      ),
      store_modifier AS (${storeModifiersSql(organizationId)}),
      theoretical AS (
        SELECT
          ${recipeIngredient.ingredientId} AS ingredient_id,
          SUM(${recipeIngredient.requiredQuantity} / ${recipe.recipeYield} * sold.servings) AS consumption
        FROM sold
        LEFT JOIN store_modifier ON store_modifier.catalog_modifier_id = sold.modifier_id
        JOIN ${recipe} ON ${recipe.menuItemId} = sold.menu_item_id OR ${recipe.modifierId} = store_modifier.id OR ${recipe.id} = sold.packaging_recipe_id
        JOIN ${recipeIngredient} ON ${recipeIngredient.recipeId} = ${recipe.id}
        WHERE ${eq(recipe.organizationId, organizationId)}
        GROUP BY 1
      )
      SELECT
        ${ingredient.id} AS "ingredientId",
        ${ingredient.name} AS name,
        ${ingredient.unitCode} AS "unitCode",
        ${round(opening)}::text AS opening,
        ${round(movement('received'))}::text AS received,
        ${round(movement('transferred_in'))}::text AS "transferredIn",
        ${round(movement('transferred_out'))}::text AS "transferredOut",
        ${round(movement('consumed'))}::text AS consumed,
        ${round(movement('wasted'))}::text AS wasted,
        CASE WHEN ${movement('unpriced_waste')} = 0 THEN ROUND(${movement('wasted_cost')}, 2)::text END AS "wastedCost",
        ${round(movement('adjusted'))}::text AS adjusted,
        ${round(closing)}::text AS closing,
        ${theoreticalConsumption}::text AS "theoreticalConsumption",
        ${actualConsumption}::text AS "actualConsumption",
        (${actualConsumption} - ${theoreticalConsumption})::text AS variance
      FROM ${ingredient}
      LEFT JOIN movement ON movement.ingredient_id = ${ingredient.id}
      LEFT JOIN theoretical ON theoretical.ingredient_id = ${ingredient.id}
      WHERE ${and(eq(ingredient.organizationId, organizationId), eq(ingredient.unlimitedStock, false))}
      ORDER BY ${ingredient.sortOrder}, ${localizedTextSql(ingredient.name, lang)}, ${ingredient.id}
    `),
      this.db
        .select({
          reason: sql<WasteReason>`${inventoryTransaction.wasteReason}`,
          occurrences: sql<number>`COUNT(DISTINCT COALESCE(${inventoryTransaction.wasteBatchId}, ${inventoryTransaction.id}))::int`,
          cost: sql<
            string | null
          >`CASE WHEN COUNT(*) FILTER (WHERE ${unitCost} IS NULL) = 0 THEN ROUND(-SUM(${quantity} * ${unitCost}), 2)::text END`,
        })
        .from(inventoryTransaction)
        .innerJoin(
          ingredient,
          eq(ingredient.id, inventoryTransaction.ingredientId),
        )
        .where(
          and(
            eq(inventoryTransaction.organizationId, organizationId),
            eq(ingredient.unlimitedStock, false),
            inPeriod,
            isWaste,
          ),
        )
        .groupBy(inventoryTransaction.wasteReason)
        .orderBy(inventoryTransaction.wasteReason),
    ]);

    const numberFields = INVENTORY_REPORT_NUMBER_FILTER_FIELDS.filter(
      (field) => canReadPurchasing || field !== 'wastedCost',
    );
    const page = pageReportRows(
      rows.map(({ wastedCost, ...row }) => ({
        ...row,
        ...(canReadPurchasing && { wastedCost }),
      })),
      query,
      {
        values: (row) => ({
          name: localize(row.name, lang),
          unitCode: row.unitCode,
          ...Object.fromEntries(
            numberFields.map((field) => [field, numberOrNull(row[field])]),
          ),
        }),
        stringFields: INVENTORY_REPORT_STRING_FILTER_FIELDS,
        enumFields: INVENTORY_REPORT_ENUM_FILTER_FIELDS,
        numberFields,
        textFields: INVENTORY_REPORT_STRING_FILTER_FIELDS,
      },
    );

    return {
      ...page,
      wasteByReason: wasteByReason.map(({ cost, ...reason }) => ({
        ...reason,
        ...(canReadPurchasing && { cost }),
      })),
    };
  }
}
