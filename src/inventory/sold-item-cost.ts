import { type SQL, sql } from 'drizzle-orm';

import { order, orderItem } from '../db/schema/orders.js';
import { storeModifiersSql } from '../menus/store-modifier-sql.js';

import { recipeCostSql } from './pricing.js';
import { itemPackagingSql } from './takeaway-packaging.js';

// movements 要有 order_item_id 與 quantity；沒有食譜或食材未定價時 cost 為 null
export const soldItemCostSql = (
  organizationId: string,
  movements: SQL,
  key: 'menuItem' | 'orderItem',
  filter?: SQL,
): SQL => sql`
  WITH movements AS (${movements}),
  recipe_cost AS (${recipeCostSql(organizationId)}),
  store_modifier AS (${storeModifiersSql(organizationId)}),
  sold AS (
    SELECT
      ${orderItem.id} AS order_item_id,
      ${orderItem.menuItemId} AS menu_item_id,
      ${orderItem.modifiers} AS modifiers,
      ${orderItem.addOns} AS add_ons,
      ${orderItem.servingTemperatureLevel} AS serving_temperature_level,
      ${orderItem.cupSeal} AS cup_seal,
      movements.quantity,
      jsonb_path_exists(COALESCE(${orderItem.addOns}, '[]'::jsonb), '$[*].comboGroupId') AS is_combo
    FROM movements
    JOIN ${orderItem} ON ${orderItem.id} = movements.order_item_id
    JOIN ${order} ON ${order.id} = ${orderItem.orderId}
    WHERE ${filter ?? sql`true`}
  ),
  part AS (
    SELECT
      order_item_id,
      menu_item_id AS owner,
      menu_item_id,
      NULL::text AS modifier_id,
      NULL::text AS packaging_recipe_id,
      quantity,
      is_combo
    FROM sold
    UNION ALL
    SELECT order_item_id, menu_item_id, NULL, modifier.value ->> 'modifierId', NULL, quantity, is_combo
    FROM sold
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(modifiers, '[]'::jsonb)) AS modifier
    UNION ALL
    SELECT order_item_id, add_on.value ->> 'menuItemId', add_on.value ->> 'menuItemId', NULL, NULL, quantity, false
    FROM sold
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(add_ons, '[]'::jsonb)) AS add_on
    UNION ALL
    SELECT order_item_id, add_on.value ->> 'menuItemId', NULL, modifier.value ->> 'modifierId', NULL, quantity, false
    FROM sold
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(add_ons, '[]'::jsonb)) AS add_on
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(add_on.value -> 'modifiers', '[]'::jsonb)) AS modifier
    UNION ALL
    SELECT sold.order_item_id, packaging.menu_item_id, NULL, NULL, packaging.recipe_id, quantity, false
    FROM sold
    CROSS JOIN LATERAL (${itemPackagingSql(organizationId, {
      addOns: sql`sold.add_ons`,
      cupSeal: sql`sold.cup_seal`,
      menuItemId: sql`sold.menu_item_id`,
      modifiers: sql`sold.modifiers`,
      servingTemperatureLevel: sql`sold.serving_temperature_level`,
    })}) AS packaging
  )
  SELECT
    ${key === 'menuItem' ? sql`part.owner` : sql`part.order_item_id`} AS key,
    CASE WHEN bool_and(recipe_cost.cost IS NOT NULL OR (part.modifier_id IS NOT NULL AND recipe_cost.modifier_id IS NULL))
      THEN ROUND(SUM(part.quantity * COALESCE(recipe_cost.cost, 0)), 2)::text
    END AS cost,
    CASE WHEN bool_and(recipe_cost.cost IS NOT NULL OR (part.modifier_id IS NOT NULL AND recipe_cost.modifier_id IS NULL))
      THEN ROUND(SUM(part.quantity * COALESCE(recipe_cost.gross_cost, 0)), 2)::text
    END AS "grossCost"
  FROM part
  LEFT JOIN store_modifier ON store_modifier.catalog_modifier_id = part.modifier_id
  LEFT JOIN recipe_cost ON CASE
    WHEN part.packaging_recipe_id IS NOT NULL THEN recipe_cost.recipe_id = part.packaging_recipe_id
    WHEN part.modifier_id IS NULL THEN recipe_cost.menu_item_id = part.menu_item_id
    ELSE recipe_cost.modifier_id = store_modifier.id
  END
  WHERE NOT (part.is_combo AND recipe_cost.menu_item_id IS NULL AND recipe_cost.modifier_id IS NULL)
  GROUP BY 1
`;
