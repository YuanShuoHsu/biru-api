import { and, eq, sql, type SQL } from 'drizzle-orm';

import {
  DEFAULT_CUP_SIZE,
  SERVING_TEMPERATURE_OF_LEVEL,
} from '../common/constants/serving-temperature.js';
import type { ServingTemperatureLevel } from '../db/schema/enums.js';
import {
  takeawayPackaging,
  type TakeawayPackaging,
} from '../db/schema/inventory.js';
import type { OrderItemAddOnSnapshot } from '../db/schema/orders.js';

export const packagingKey = ({
  servingTemperature,
  cupSize,
  cupSeal,
}: Pick<TakeawayPackaging, 'servingTemperature' | 'cupSize' | 'cupSeal'>) =>
  `${servingTemperature}:${cupSize}:${cupSeal}`;

export const takeawayPackagingKey = ({
  cupSeal,
  modifiers,
  servingTemperatureLevel,
}: {
  cupSeal?: OrderItemAddOnSnapshot['cupSeal'] | null;
  modifiers: OrderItemAddOnSnapshot['modifiers'] | null;
  servingTemperatureLevel?: ServingTemperatureLevel | null;
}): string | null =>
  servingTemperatureLevel && cupSeal
    ? packagingKey({
        servingTemperature:
          SERVING_TEMPERATURE_OF_LEVEL[servingTemperatureLevel],
        cupSize:
          modifiers?.find((mod) => mod.cupSize)?.cupSize ?? DEFAULT_CUP_SIZE,
        cupSeal,
      })
    : null;

// takeawayPackagingKey 的 SQL 版：一筆訂單品項與它的每個加購各用到哪份包材食譜，
// 規則要和扣庫存一致，否則報表的理論耗用會對不上實際耗用
export const itemPackagingSql = (
  organizationId: string,
  item: Record<
    | 'addOns'
    | 'cupSeal'
    | 'menuItemId'
    | 'modifiers'
    | 'servingTemperatureLevel',
    SQL
  >,
): SQL => sql`
  SELECT cup.menu_item_id, ${takeawayPackaging.recipeId} AS recipe_id
  FROM (
    SELECT
      ${item.menuItemId} AS menu_item_id,
      ${item.servingTemperatureLevel}::text AS serving_temperature_level,
      ${item.modifiers} AS modifiers,
      ${item.cupSeal}::text AS cup_seal
    UNION ALL
    SELECT
      add_on.value ->> 'menuItemId',
      add_on.value ->> 'servingTemperatureLevel',
      add_on.value -> 'modifiers',
      add_on.value ->> 'cupSeal'
    FROM jsonb_array_elements(COALESCE(${item.addOns}, '[]'::jsonb)) AS add_on
  ) AS cup
  JOIN ${takeawayPackaging} ON ${and(
    eq(takeawayPackaging.organizationId, organizationId),
    sql`${takeawayPackaging.servingTemperature}::text = CASE cup.serving_temperature_level ${sql.join(
      Object.entries(SERVING_TEMPERATURE_OF_LEVEL).map(
        ([level, temperature]) => sql`WHEN ${level} THEN ${temperature}::text`,
      ),
      sql` `,
    )} END`,
    sql`${takeawayPackaging.cupSize}::text = COALESCE(jsonb_path_query_first(cup.modifiers, '$[*].cupSize') #>> '{}', ${DEFAULT_CUP_SIZE}::text)`,
    sql`${takeawayPackaging.cupSeal}::text = cup.cup_seal`,
  )}
`;
