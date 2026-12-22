import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias, type PgColumn } from 'drizzle-orm/pg-core';

import { allergenEnum, type Allergen } from '../db/schema/enums.js';
import {
  LABELED_ANIMALS,
  ingredient,
  recipe,
  recipeIngredient,
  type AnimalOrigins,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { LABEL_FIELDS } from './dto/create-ingredient.dto.js';

// https://www.bsmi.gov.tw/wSite/public/Data/f1247018671891.pdf （包裝食品宣稱為素食之標示規定，衛署食字第0970402575號）
export const VEGETARIAN_CATEGORIES = [
  'Vegan',
  'Ovo',
  'Lacto',
  'OvoLacto',
  'FivePungent',
] as const;
export type VegetarianCategory = (typeof VEGETARIAN_CATEGORIES)[number];

export interface RecipeLabels {
  animalOrigins: AnimalOrigins;
  geneticallyModified: boolean;
  allergens: Allergen[];
  vegetarianCategory: VegetarianCategory | null;
  derivable: boolean;
  complete: boolean;
}

export const UNDERIVABLE_LABELS: RecipeLabels = {
  animalOrigins: {},
  geneticallyModified: false,
  allergens: [],
  vegetarianCategory: null,
  derivable: false,
  complete: false,
};

export const vegetarianCategoryOf = ({
  containsMeat,
  containsEgg,
  containsMilk,
  containsFivePungent,
}: Record<
  'containsMeat' | 'containsEgg' | 'containsMilk' | 'containsFivePungent',
  boolean
>): VegetarianCategory | null => {
  if (containsMeat) return null;
  // 植物五辛素可含奶或蛋
  if (containsFivePungent) return 'FivePungent';
  if (containsEgg && containsMilk) return 'OvoLacto';
  if (containsEgg) return 'Ovo';
  if (containsMilk) return 'Lacto';

  return 'Vegan';
};

// 標示欄位都有預設值，全為預設值時分不出「沒填」與「都不含」，一律當成沒填
export const hasLabelsSql = (
  table: Record<(typeof LABEL_FIELDS)[number], PgColumn>,
): SQL<boolean> =>
  sql<boolean>`coalesce(${sql.join(
    [
      sql`${table.animalOrigins} is not null`,
      sql`cardinality(${table.allergens}) > 0`,
      table.containsEgg,
      table.containsFivePungent,
      table.containsMeat,
      table.containsMilk,
      table.geneticallyModified,
    ],
    sql` or `,
  )}, false)`;

const line = alias(recipeIngredient, 'label_line');
const used = alias(ingredient, 'label_used');
const sourceLine = alias(recipeIngredient, 'label_source_line');
const material = alias(ingredient, 'label_material');

// 自製半成品（ingredient.recipe_id）不存標示，改用它來源食譜的原料；來源食譜不能再含自製半成品（sourceRecipeNested），所以只展開一層，與 recipeCostSql 相同。來源食譜沒有材料時 material 為 null，留著才算得出標示不完整
const materialsSql = sql`from ${recipeIngredient} as ${line}
    inner join ${ingredient} as ${used} on ${used.id} = ${line.ingredientId}
    left join ${recipeIngredient} as ${sourceLine} on ${sourceLine.recipeId} = ${used.recipeId}
    left join ${ingredient} as ${material} on ${material.id} = case when ${used.recipeId} is null then ${used.id} else ${sourceLine.ingredientId} end
    where ${line.recipeId} = ${recipe.id}`;

const anyMaterial = (column: PgColumn) =>
  sql<boolean>`coalesce((select bool_or(${column}) ${materialsSql}), false)`;

export const recipeLabelsSql = (
  organizationId: string,
  menuItemIds?: string[],
): SQL => sql`
  SELECT
    ${recipe.id} AS recipe_id,
    ${recipe.menuItemId} AS menu_item_id,
    ${recipe.modifierId} AS modifier_id,
    exists(select 1 from ${recipeIngredient} as ${line} where ${line.recipeId} = ${recipe.id}) AS derivable,
    coalesce((select bool_and(${hasLabelsSql(material)}) ${materialsSql}), false) AS complete,
    ${sql.join(
      LABELED_ANIMALS.map(
        (animal) =>
          sql`coalesce((select array_agg(distinct code order by code)
      from (select jsonb_array_elements_text(${material.animalOrigins} -> ${animal}::text) as code ${materialsSql}) as origins), '{}')::text[] AS ${sql.identifier(`${animal}_origins`)}`,
      ),
      sql`, `,
    )},
    coalesce((select array_agg(distinct allergen order by allergen)::text[]
      from (select unnest(${material.allergens}) as allergen ${materialsSql}) as allergens), '{}')::text[] AS allergens,
    ${anyMaterial(material.geneticallyModified)} AS genetically_modified,
    ${anyMaterial(material.containsMeat)} AS contains_meat,
    ${anyMaterial(material.containsEgg)} AS contains_egg,
    ${anyMaterial(material.containsMilk)} AS contains_milk,
    ${anyMaterial(material.containsFivePungent)} AS contains_five_pungent
  FROM ${recipe}
  WHERE ${and(
    eq(recipe.organizationId, organizationId),
    menuItemIds ? inArray(recipe.menuItemId, menuItemIds) : undefined,
  )}
`;

interface RecipeLabelRow extends Record<string, unknown> {
  menu_item_id: string | null;
  modifier_id: string | null;
  derivable: boolean;
  complete: boolean;
  pork_origins: string[];
  beef_origins: string[];
  allergens: Allergen[];
  genetically_modified: boolean;
  contains_meat: boolean;
  contains_egg: boolean;
  contains_milk: boolean;
  contains_five_pungent: boolean;
}

const labelsOf = (row: RecipeLabelRow): RecipeLabels => {
  if (!row.derivable) return UNDERIVABLE_LABELS;
  const origins = { pork: row.pork_origins, beef: row.beef_origins };
  const has = (...allergens: Allergen[]) =>
    allergens.some((allergen) => row.allergens.includes(allergen));
  // 過敏原與素食旗標分開填，只填一邊時以含有的那邊為準
  // https://www.mohw.gov.tw/fp-3797-43376-1.html
  const containsEgg = row.contains_egg || has('Egg');
  const containsMilk = row.contains_milk || has('Milk');
  const containsMeat =
    row.contains_meat ||
    has('Crustacean', 'Fish') ||
    LABELED_ANIMALS.some((animal) => origins[animal].length > 0);

  return {
    animalOrigins: Object.fromEntries(
      LABELED_ANIMALS.flatMap((animal) =>
        origins[animal].length ? [[animal, origins[animal]] as const] : [],
      ),
    ),
    geneticallyModified: row.genetically_modified,
    allergens: allergenEnum.enumValues.filter(
      (allergen) =>
        has(allergen) ||
        (allergen === 'Egg' && containsEgg) ||
        (allergen === 'Milk' && containsMilk),
    ),
    vegetarianCategory: row.complete
      ? vegetarianCategoryOf({
          containsMeat,
          containsEgg,
          containsMilk,
          containsFivePungent: row.contains_five_pungent,
        })
      : null,
    derivable: true,
    complete: row.complete,
  };
};

export interface RecipeLabelsByTarget {
  menuItems: Map<string, RecipeLabels>;
  modifiers: Map<string, RecipeLabels>;
}

export const recipeLabelsOf = async (
  db: Pick<DrizzleDB, 'execute'>,
  organizationId: string,
  menuItemIds?: string[],
): Promise<RecipeLabelsByTarget> => {
  const result: RecipeLabelsByTarget = {
    menuItems: new Map(),
    modifiers: new Map(),
  };
  if (menuItemIds?.length === 0) return result;

  const { rows } = await db.execute<RecipeLabelRow>(
    recipeLabelsSql(organizationId, menuItemIds),
  );
  for (const row of rows) {
    if (row.menu_item_id) result.menuItems.set(row.menu_item_id, labelsOf(row));
    if (row.modifier_id) result.modifiers.set(row.modifier_id, labelsOf(row));
  }

  return result;
};
