import { and, eq, inArray, or } from 'drizzle-orm';

import {
  recipe,
  recipeIngredient,
  takeawayPackaging,
} from '../db/schema/inventory.js';
import type { OrderItem } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { loadStoreModifierIds } from '../menus/store-catalog-reads.js';

import { packagingKey, takeawayPackagingKey } from './takeaway-packaging.js';

type ItemUsage = Pick<
  OrderItem,
  | 'addOns'
  | 'cupSeal'
  | 'id'
  | 'menuItemId'
  | 'modifiers'
  | 'servingTemperatureLevel'
>;

export const loadOrderItemIngredientIds = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  items: ItemUsage[],
): Promise<Map<string, Set<string>>> => {
  const cupsOf = (item: ItemUsage) => [item, ...(item.addOns ?? [])];
  const cups = items.flatMap(cupsOf);
  const storeModifierIdOf = await loadStoreModifierIds(
    db,
    organizationId,
    cups.flatMap(({ modifiers }) =>
      (modifiers ?? []).map(({ modifierId }) => modifierId),
    ),
  );
  const packaging = await db
    .select()
    .from(takeawayPackaging)
    .where(eq(takeawayPackaging.organizationId, organizationId));
  const packagingRecipeIdOf = new Map(
    packaging.map((row) => [packagingKey(row), row.recipeId]),
  );

  const lines = await db
    .select({
      ingredientId: recipeIngredient.ingredientId,
      menuItemId: recipe.menuItemId,
      modifierId: recipe.modifierId,
      recipeId: recipe.id,
    })
    .from(recipe)
    .innerJoin(recipeIngredient, eq(recipeIngredient.recipeId, recipe.id))
    .where(
      and(
        eq(recipe.organizationId, organizationId),
        or(
          inArray(recipe.menuItemId, [
            ...new Set(cups.map(({ menuItemId }) => menuItemId)),
          ]),
          inArray(recipe.modifierId, [...storeModifierIdOf.values()]),
          inArray(recipe.id, [...packagingRecipeIdOf.values()]),
        ),
      ),
    );
  const ingredientIdsOf = new Map<string, string[]>();
  for (const { ingredientId, menuItemId, modifierId, recipeId } of lines)
    for (const key of [menuItemId, modifierId, recipeId])
      if (key)
        ingredientIdsOf.set(key, [
          ...(ingredientIdsOf.get(key) ?? []),
          ingredientId,
        ]);

  return new Map(
    items.map((item) => [
      item.id,
      new Set(
        cupsOf(item)
          .flatMap((cup) => {
            const key = takeawayPackagingKey(cup);
            return [
              cup.menuItemId,
              ...(cup.modifiers ?? []).map(({ modifierId }) =>
                storeModifierIdOf.get(modifierId),
              ),
              key && packagingRecipeIdOf.get(key),
            ];
          })
          .flatMap((key) => (key ? (ingredientIdsOf.get(key) ?? []) : [])),
      ),
    ]),
  );
};
