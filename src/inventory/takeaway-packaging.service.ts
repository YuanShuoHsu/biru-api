import { Inject, Injectable } from '@nestjs/common';

import { randomUUID } from 'crypto';
import { and, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';

import {
  DEFAULT_CUP_SEAL,
  DEFAULT_CUP_SIZE,
} from '../common/constants/serving-temperature.js';
import { catalogModifier, catalogModifierGroup } from '../db/schema/catalog.js';
import {
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureEnum,
  type LocalizedText,
  type ServingTemperature,
} from '../db/schema/enums.js';
import {
  ingredient,
  recipe,
  takeawayPackaging,
  type TakeawayPackaging,
} from '../db/schema/inventory.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { ownedByStore } from '../menus/store-catalog-reads.js';

import type {
  TakeawayPackagingItemDto,
  TakeawayPackagingResponseDto,
} from './dto/takeaway-packaging.dto.js';
import { badRequestError, notFoundError } from './inventory-errors.js';
import { recipeCostSql } from './pricing.js';
import { packagingKey } from './takeaway-packaging.js';

const COMBINATIONS = servingTemperatureEnum.enumValues.flatMap(
  (servingTemperature) =>
    cupSizeEnum.enumValues.flatMap((cupSize) =>
      cupSealEnum.enumValues.map((cupSeal) => ({
        servingTemperature,
        cupSize,
        cupSeal,
      })),
    ),
);

@Injectable()
export class TakeawayPackagingService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    canReadPurchasing = true,
  ): Promise<TakeawayPackagingResponseDto[]> {
    const [{ rows }, cupModifiers] = await Promise.all([
      this.db.execute<
        Pick<
          TakeawayPackaging,
          'cupSeal' | 'cupSize' | 'recipeId' | 'servingTemperature'
        > & { cost: string | null; recipeName: LocalizedText }
      >(sql`
        WITH recipe_cost AS (${recipeCostSql(organizationId)})
        SELECT
          ${takeawayPackaging.servingTemperature} AS "servingTemperature",
          ${takeawayPackaging.cupSize} AS "cupSize",
          ${takeawayPackaging.cupSeal} AS "cupSeal",
          ${recipe.id} AS "recipeId",
          ${recipe.name} AS "recipeName",
          ROUND(recipe_cost.gross_cost, 2)::text AS cost
        FROM ${takeawayPackaging}
        JOIN ${recipe} ON ${recipe.id} = ${takeawayPackaging.recipeId}
        JOIN recipe_cost ON recipe_cost.recipe_id = ${recipe.id}
        WHERE ${eq(takeawayPackaging.organizationId, organizationId)}
      `),
      this.db
        .select({
          cupSeal: catalogModifier.cupSeal,
          cupSize: catalogModifier.cupSize,
          servingTemperatures: catalogModifier.servingTemperatures,
        })
        .from(catalogModifier)
        .innerJoin(
          catalogModifierGroup,
          eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
        )
        .where(
          and(
            ownedByStore(
              catalogModifierGroup.ownerOrganizationId,
              organizationId,
            ),
            or(
              isNotNull(catalogModifier.cupSeal),
              isNotNull(catalogModifier.cupSize),
            ),
          ),
        ),
    ]);

    const configured = new Map(rows.map((row) => [packagingKey(row), row]));
    const canChoose = (
      servingTemperature: ServingTemperature,
      matches: (modifier: (typeof cupModifiers)[number]) => boolean,
    ) =>
      cupModifiers.some(
        (modifier) =>
          matches(modifier) &&
          (modifier.servingTemperatures?.includes(servingTemperature) ?? true),
      );

    return COMBINATIONS.flatMap((combination) => {
      const { servingTemperature, cupSize, cupSeal } = combination;
      const found = configured.get(packagingKey(combination));
      const sold =
        (cupSize === DEFAULT_CUP_SIZE ||
          canChoose(servingTemperature, (mod) => mod.cupSize === cupSize)) &&
        (cupSeal === DEFAULT_CUP_SEAL ||
          canChoose(servingTemperature, (mod) => mod.cupSeal === cupSeal));
      if (!found && !sold) return [];

      return [
        {
          ...combination,
          recipeId: found?.recipeId ?? null,
          recipeName: found?.recipeName ?? null,
          ...(canReadPurchasing && {
            cost: found?.cost == null ? null : Number(found.cost),
          }),
        },
      ];
    });
  }

  async replaceAll(
    organizationId: string,
    items: TakeawayPackagingItemDto[],
  ): Promise<void> {
    const recipeIds = [...new Set(items.map(({ recipeId }) => recipeId))];
    const keys = new Set(items.map(packagingKey));

    await this.db.transaction(async (tx) => {
      if (recipeIds.length) {
        const recipes = await tx
          .select({
            menuItemId: recipe.menuItemId,
            modifierId: recipe.modifierId,
          })
          .from(recipe)
          .where(
            and(
              eq(recipe.organizationId, organizationId),
              inArray(recipe.id, recipeIds),
            ),
          )
          .for('key share');
        if (recipes.length !== recipeIds.length)
          throw notFoundError('recipeNotFound');

        const [sourced] = await tx
          .select({ id: ingredient.id })
          .from(ingredient)
          .where(inArray(ingredient.recipeId, recipeIds))
          .limit(1);
        if (
          sourced ||
          recipes.some(({ menuItemId, modifierId }) => menuItemId ?? modifierId)
        )
          throw badRequestError('takeawayPackagingRecipeBound');
      }

      const current = await tx
        .select()
        .from(takeawayPackaging)
        .where(eq(takeawayPackaging.organizationId, organizationId));
      const removedIds = current
        .filter((row) => !keys.has(packagingKey(row)))
        .map(({ id }) => id);
      if (removedIds.length)
        await tx
          .delete(takeawayPackaging)
          .where(inArray(takeawayPackaging.id, removedIds));

      // https://orm.drizzle.team/docs/insert#upserts-and-conflicts
      if (items.length)
        await tx
          .insert(takeawayPackaging)
          .values(
            items.map(({ servingTemperature, cupSize, cupSeal, recipeId }) => ({
              id: randomUUID(),
              organizationId,
              servingTemperature,
              cupSize,
              cupSeal,
              recipeId,
            })),
          )
          .onConflictDoUpdate({
            target: [
              takeawayPackaging.organizationId,
              takeawayPackaging.servingTemperature,
              takeawayPackaging.cupSize,
              takeawayPackaging.cupSeal,
            ],
            set: { recipeId: sql`excluded.recipe_id`, updatedAt: new Date() },
            setWhere: ne(takeawayPackaging.recipeId, sql`excluded.recipe_id`),
          });
    });
  }
}
