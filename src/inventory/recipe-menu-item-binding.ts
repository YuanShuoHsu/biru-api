import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';

import type { PgColumn } from 'drizzle-orm/pg-core';

import { isUniqueViolation } from '../common/utils/pg-errors.js';
import { catalogItem } from '../db/schema/catalog.js';
import type { LocalizedText } from '../db/schema/enums.js';
import { ingredient, recipe } from '../db/schema/inventory.js';
import { menu, menuItem } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

type Tx = Pick<DrizzleDB, 'select' | 'transaction' | 'update'>;

type BoundRecipe = {
  id: string;
  name: LocalizedText;
  recipeYield: number;
};

const sameName = (column: PgColumn, name: LocalizedText): SQL => {
  const other = sql`${JSON.stringify(name)}::jsonb`;

  return sql`(
    exists (
      select 1
      from jsonb_each_text(${column}) as entry
      where btrim(entry.value) <> ''
        and lower(btrim(entry.value)) = lower(btrim(${other} ->> entry.key))
    )
    and not exists (
      select 1
      from jsonb_each_text(${column}) as entry
      where btrim(entry.value) <> ''
        and btrim(coalesce(${other} ->> entry.key, '')) <> ''
        and lower(btrim(entry.value)) <> lower(btrim(${other} ->> entry.key))
    )
  )`;
};

const claim = async (
  tx: Tx,
  recipeId: string,
  menuItemId: string,
): Promise<boolean> => {
  try {
    const claimed = await tx.transaction((savepoint) =>
      savepoint
        .update(recipe)
        .set({ menuItemId, updatedAt: new Date() })
        .where(
          and(
            eq(recipe.id, recipeId),
            isNull(recipe.menuItemId),
            isNull(recipe.modifierId),
          ),
        )
        .returning({ id: recipe.id }),
    );

    return claimed.length > 0;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
};

export const bindRecipeByMenuItemName = async (
  tx: Tx,
  params: {
    menuItemId: string;
    name: LocalizedText;
    organizationId: string;
  },
): Promise<BoundRecipe | null> => {
  const [candidates, bound] = await Promise.all([
    tx
      .select({
        id: recipe.id,
        name: recipe.name,
        recipeYield: recipe.recipeYield,
      })
      .from(recipe)
      .where(
        and(
          eq(recipe.organizationId, params.organizationId),
          isNull(recipe.menuItemId),
          isNull(recipe.modifierId),
          sameName(recipe.name, params.name),
          sql`not exists (select 1 from ${ingredient} where ${ingredient.recipeId} = ${recipe.id})`,
        ),
      )
      .limit(2),
    tx
      .select({ id: recipe.id })
      .from(recipe)
      .where(eq(recipe.menuItemId, params.menuItemId))
      .limit(1),
  ]);
  if (bound.length || candidates.length !== 1) return null;

  return (await claim(tx, candidates[0].id, params.menuItemId))
    ? candidates[0]
    : null;
};

export const bindMenuItemByRecipeName = async (
  tx: Tx,
  params: {
    name: LocalizedText;
    organizationId: string;
    recipeId: string;
  },
): Promise<string | null> => {
  const candidates = await tx
    .select({ id: menuItem.id })
    .from(menuItem)
    .innerJoin(menu, eq(menu.id, menuItem.menuId))
    .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
    .where(
      and(
        eq(menu.organizationId, params.organizationId),
        sameName(catalogItem.name, params.name),
        sql`not exists (select 1 from ${recipe} where ${recipe.menuItemId} = ${menuItem.id})`,
        sql`not exists (select 1 from ${ingredient} where ${ingredient.recipeId} = ${params.recipeId})`,
      ),
    )
    .limit(2);
  if (candidates.length !== 1) return null;

  return (await claim(tx, params.recipeId, candidates[0].id))
    ? candidates[0].id
    : null;
};
