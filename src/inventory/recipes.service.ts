import { Inject, Injectable } from '@nestjs/common';

import { randomUUID } from 'crypto';
import {
  and,
  asc,
  count,
  eq,
  exists,
  getTableColumns,
  ilike,
  inArray,
  isNotNull,
  isNull,
  max,
  notExists,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import {
  buildFilterCondition,
  buildLocalizedTextFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import {
  isCheckViolation,
  isForeignKeyViolation,
  isUniqueViolation,
  pgConstraint,
} from '../common/utils/pg-errors.js';
import { reorderSortOrders } from '../common/utils/sort-order.js';
import { catalogItem } from '../db/schema/catalog.js';
import type { Language, LocalizedText } from '../db/schema/enums.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
  takeawayPackaging,
  type Ingredient,
  type Recipe,
  type RecipeIngredient,
} from '../db/schema/inventory.js';
import { menu, menuItem, modifier, offer } from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { notFoundError as menuNotFoundError } from '../menus/menu-errors.js';
import { localize } from '../menus/menus-public.service.js';
import { ensureStoreModifier } from '../menus/store-modifier-override.js';

import {
  CreateRecipeDto,
  CreateRecipeIngredientDto,
  UpdateRecipeDto,
  UpdateRecipeIngredientDto,
} from './dto/create-recipe.dto.js';
import {
  RECIPE_INGREDIENT_DATE_FILTER_FIELDS,
  RECIPE_INGREDIENT_NUMBER_FILTER_FIELDS,
  RECIPE_INGREDIENT_STRING_FILTER_FIELDS,
  RecipeIngredientPaginationQueryDto,
} from './dto/recipe-ingredient-pagination-query.dto.js';
import {
  RECIPE_DATE_FILTER_FIELDS,
  RECIPE_NUMBER_FILTER_FIELDS,
  RECIPE_STRING_FILTER_FIELDS,
  RecipePaginationQueryDto,
} from './dto/recipe-pagination-query.dto.js';
import {
  RecipeIngredientResponseDto,
  RecipeResponseDto,
} from './dto/recipe-response.dto.js';
import { approximatePiecesOf } from './approximate-pieces.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { unitPriceSql } from './pricing.js';
import { RecipePdfService } from './recipe-pdf.service.js';
import { bindMenuItemByRecipeName } from './recipe-menu-item-binding.js';
import {
  isRecipeYieldUnpaired,
  sourceRecipeUpdateErrorCode,
} from './recipe-rules.js';

const totalCostOf = (
  materials: RecipeIngredientResponseDto[],
): number | null =>
  materials.length === 0 || materials.some(({ cost }) => cost == null)
    ? null
    : materials.reduce((sum, { cost }) => sum + (cost ?? 0), 0);

const PURCHASING_FIELDS: string[] = ['unitPrice', 'cost'];

export const rethrowBindingConflict = (error: unknown): never => {
  const constraint = pgConstraint(error);
  if (isUniqueViolation(error) && constraint === 'recipe_menuItemId_uidx')
    throw conflictError('recipeMenuItemTaken');
  if (isUniqueViolation(error) && constraint === 'recipe_modifierId_uidx')
    throw conflictError('recipeModifierTaken');
  if (
    isCheckViolation(error) &&
    constraint === 'recipe_menuItemId_modifierId_check'
  )
    throw conflictError('recipeMenuItemAndModifier');
  throw error;
};

// 食譜收、回傳的選項 id 是目錄 id，存的是本店覆寫列 id
export const storeModifierIdOf = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  organizationId: string,
  catalogModifierId: string | null | undefined,
): Promise<string | null | undefined> => {
  if (!catalogModifierId) return catalogModifierId;

  const id = await ensureStoreModifier(tx, organizationId, catalogModifierId);
  if (!id) throw menuNotFoundError('modifierNotFound');

  return id;
};

const RECIPE_INGREDIENT_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  unitPrice: 'last',
  cost: 'last',
};

@Injectable()
export class RecipesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly recipePdfService: RecipePdfService,
  ) {}

  async findAll(
    organizationId: string,
    query: RecipePaginationQueryDto = {},
    canReadPurchasing = true,
  ): Promise<{ data: RecipeResponseDto[]; total: number }> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
      hasMenuItem,
    } = query;

    const fieldMap: Record<string, Column | SQL> = {
      recipeYield: recipe.recipeYield,
      createdAt: recipe.createdAt,
      updatedAt: recipe.updatedAt,
    };

    const localizedName = localizedTextSql(
      recipe.name,
      toLanguage(I18nContext.current()?.lang),
    );
    const orderBy = sortBy
      ? [
          orderByDirection(
            sortBy === 'name' ? localizedName : fieldMap[sortBy],
            sortDirection,
          ),
          asc(recipe.id),
        ]
      : [asc(localizedName), asc(recipe.id)];

    const where = and(
      eq(recipe.organizationId, organizationId),
      hasMenuItem === undefined
        ? undefined
        : hasMenuItem
          ? isNotNull(recipe.menuItemId)
          : and(isNull(recipe.menuItemId), isNull(recipe.modifierId)),
      filterField === 'name' && filterOperator
        ? buildLocalizedTextFilterCondition(
            recipe.name,
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              RECIPE_STRING_FILTER_FIELDS,
              RECIPE_DATE_FILTER_FIELDS,
              [],
              RECIPE_NUMBER_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          buildLocalizedTextFilterCondition(recipe.name, 'contains', value),
          ilike(localTimeText(recipe.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(recipe.updatedAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(recipe)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(recipe).where(where),
    ]);

    return { data: await this.toResponse(data, canReadPurchasing), total };
  }

  private async detailOf(
    found: typeof recipe.$inferSelect,
    canReadPurchasing: boolean,
  ): Promise<RecipeResponseDto> {
    const materials = await this.materialsOf([found.id], canReadPurchasing);
    const [response] = await this.toResponse(
      [found],
      canReadPurchasing,
      materials,
    );

    return Object.assign(response, {
      recipeIngredients: materials.get(found.id) ?? [],
    });
  }

  async findOne(
    recipeId: string,
    canReadPurchasing = true,
  ): Promise<RecipeResponseDto> {
    const found = await this.db.query.recipe.findFirst({
      where: eq(recipe.id, recipeId),
    });
    if (!found) throw notFoundError('recipeNotFound');

    return this.detailOf(found, canReadPurchasing);
  }

  async pdf(
    recipeId: string,
    canReadPurchasing: boolean,
    lang: Language,
  ): Promise<Buffer> {
    const found = await this.db.query.recipe.findFirst({
      where: eq(recipe.id, recipeId),
    });
    if (!found) throw notFoundError('recipeNotFound');

    return this.renderPdf(
      found.organizationId,
      [found],
      canReadPurchasing,
      lang,
    );
  }

  async bookPdf(
    organizationId: string,
    canReadPurchasing: boolean,
    lang: Language,
  ): Promise<Buffer> {
    const recipes = await this.db
      .select()
      .from(recipe)
      .where(eq(recipe.organizationId, organizationId));

    return this.renderPdf(organizationId, recipes, canReadPurchasing, lang);
  }

  private async renderPdf(
    organizationId: string,
    recipes: Recipe[],
    canReadPurchasing: boolean,
    lang: Language,
  ): Promise<Buffer> {
    const materials = await this.materialsOf(
      recipes.map(({ id }) => id),
      canReadPurchasing,
    );
    const [responses, [store]] = await Promise.all([
      this.toResponse(recipes, canReadPurchasing, materials),
      this.db
        .select({ name: organization.name, currency: organization.currency })
        .from(organization)
        .where(eq(organization.id, organizationId)),
    ]);

    return this.recipePdfService.render(
      store,
      responses.map((response) =>
        Object.assign(response, {
          recipeIngredients: materials.get(response.id) ?? [],
        }),
      ),
      canReadPurchasing,
      lang,
    );
  }

  async findOneByMenuItem(
    menuItemId: string,
    canReadPurchasing = true,
  ): Promise<RecipeResponseDto | null> {
    const found = await this.db.query.recipe.findFirst({
      where: eq(recipe.menuItemId, menuItemId),
    });

    return found ? this.detailOf(found, canReadPurchasing) : null;
  }

  async findOneByCatalogModifier(
    organizationId: string,
    catalogModifierId: string,
    canReadPurchasing = true,
  ): Promise<RecipeResponseDto | null> {
    const [found] = await this.db
      .select(getTableColumns(recipe))
      .from(recipe)
      .innerJoin(modifier, eq(modifier.id, recipe.modifierId))
      .innerJoin(menu, eq(menu.id, modifier.menuId))
      .where(
        and(
          eq(menu.organizationId, organizationId),
          eq(modifier.catalogModifierId, catalogModifierId),
        ),
      );

    return found ? this.detailOf(found, canReadPurchasing) : null;
  }

  async create(
    organizationId: string,
    { menuItemId, modifierId, ...dto }: CreateRecipeDto,
  ): Promise<RecipeResponseDto> {
    if (isRecipeYieldUnpaired(dto))
      throw badRequestError('recipeYieldUnpaired');
    if (menuItemId && modifierId)
      throw badRequestError('recipeMenuItemAndModifier');
    if (modifierId && (dto.recipeYield ?? 1) !== 1)
      throw badRequestError('modifierRecipeYieldNotOne');
    await this.assertMenuItemInOrganization(organizationId, menuItemId);

    const created = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(recipe)
        .values({
          ...dto,
          id: randomUUID(),
          menuItemId,
          modifierId: await storeModifierIdOf(tx, organizationId, modifierId),
          organizationId,
        })
        .returning()
        .catch(rethrowBindingConflict);

      if (menuItemId !== undefined || modifierId) return row;

      const boundMenuItemId = await bindMenuItemByRecipeName(tx, {
        name: row.name,
        organizationId,
        recipeId: row.id,
      });

      return { ...row, menuItemId: boundMenuItemId };
    });

    const [response] = await this.toResponse([created], true);

    return response;
  }

  async update(
    recipeId: string,
    dto: UpdateRecipeDto,
  ): Promise<RecipeResponseDto> {
    if (Object.values(dto).every((value) => value === undefined)) {
      const found = await this.db.query.recipe.findFirst({
        where: eq(recipe.id, recipeId),
      });
      if (!found) throw notFoundError('recipeNotFound');

      const [response] = await this.toResponse([found], true);

      return response;
    }

    if (isRecipeYieldUnpaired(dto))
      throw badRequestError('recipeYieldUnpaired');
    await this.assertSourceRecipeUpdate(recipeId, dto);

    const [current] = await this.db
      .select({
        menuItemId: recipe.menuItemId,
        modifierId: recipe.modifierId,
        organizationId: recipe.organizationId,
        recipeYield: recipe.recipeYield,
      })
      .from(recipe)
      .where(eq(recipe.id, recipeId));
    if (!current) throw notFoundError('recipeNotFound');

    const modifierId =
      dto.modifierId === undefined ? current.modifierId : dto.modifierId;
    const menuItemId =
      dto.menuItemId === undefined ? current.menuItemId : dto.menuItemId;
    if (menuItemId && modifierId)
      throw badRequestError('recipeMenuItemAndModifier');
    if (modifierId && (dto.recipeYield ?? current.recipeYield) !== 1)
      throw badRequestError('modifierRecipeYieldNotOne');
    await this.assertMenuItemInOrganization(
      current.organizationId,
      dto.menuItemId,
    );

    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(recipe)
        .set({
          ...dto,
          modifierId: await storeModifierIdOf(
            tx,
            current.organizationId,
            dto.modifierId,
          ),
        })
        .where(eq(recipe.id, recipeId))
        .returning()
        .catch(rethrowBindingConflict);
      if (!row) throw notFoundError('recipeNotFound');

      if (
        dto.name === undefined ||
        dto.menuItemId !== undefined ||
        dto.modifierId !== undefined ||
        row.menuItemId ||
        row.modifierId
      )
        return row;

      const boundMenuItemId = await bindMenuItemByRecipeName(tx, {
        name: row.name,
        organizationId: row.organizationId,
        recipeId: row.id,
      });

      return { ...row, menuItemId: boundMenuItemId };
    });

    const [response] = await this.toResponse([updated], true);

    return response;
  }

  async remove(recipeId: string): Promise<void> {
    const packaging = this.db
      .select({ id: takeawayPackaging.id })
      .from(takeawayPackaging)
      .where(eq(takeawayPackaging.recipeId, recipeId));
    const deleted = await this.db
      .delete(recipe)
      .where(and(eq(recipe.id, recipeId), notExists(packaging)))
      .returning({ id: recipe.id })
      .catch(async (error: unknown) => {
        if (isForeignKeyViolation(error))
          throw await this.recipeInUseAsSourceError(recipeId);
        throw error;
      });
    if (deleted.length) return;

    throw (await packaging.limit(1)).length
      ? conflictError('recipeInUseAsPackaging')
      : notFoundError('recipeNotFound');
  }

  private async recipeInUseAsSourceError(recipeId: string) {
    const lang = toLanguage(I18nContext.current()?.lang);
    const ingredients = await this.db
      .select({ id: ingredient.id, name: ingredient.name })
      .from(ingredient)
      .where(eq(ingredient.recipeId, recipeId))
      .orderBy(asc(ingredient.sortOrder), asc(ingredient.id));
    const names = ingredients.map(({ name }) => localize(name, lang) ?? '');

    return conflictError(
      'recipeInUseAsSource',
      { ingredients },
      {
        names: new Intl.ListFormat(lang, { type: 'conjunction' }).format(names),
      },
    );
  }

  async findAllIngredients(
    recipeId: string,
    query: RecipeIngredientPaginationQueryDto = {},
    canReadPurchasing = true,
  ): Promise<{ data: RecipeIngredientResponseDto[]; total: number }> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;

    if (!canReadPurchasing && sortBy && PURCHASING_FIELDS.includes(sortBy))
      throw accessForbiddenError();

    const fieldMap: Record<string, Column | SQL> = {
      requiredQuantity: recipeIngredient.requiredQuantity,
      createdAt: recipeIngredient.createdAt,
      updatedAt: recipeIngredient.updatedAt,
      unitPrice: unitPriceSql,
      cost: sql`(${recipeIngredient.requiredQuantity} * ${unitPriceSql})`,
    };

    const orderBy = sortBy
      ? [
          orderByDirection(
            sortBy === 'ingredientName'
              ? localizedTextSql(
                  ingredient.name,
                  toLanguage(I18nContext.current()?.lang),
                )
              : fieldMap[sortBy],
            sortDirection,
            RECIPE_INGREDIENT_SORT_NULLS[sortBy],
          ),
          asc(recipeIngredient.id),
        ]
      : [
          asc(recipeIngredient.sortOrder),
          asc(recipeIngredient.createdAt),
          asc(recipeIngredient.id),
        ];

    const where = and(
      eq(recipeIngredient.recipeId, recipeId),
      filterField === 'ingredientName' && filterOperator
        ? buildLocalizedTextFilterCondition(
            ingredient.name,
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              RECIPE_INGREDIENT_STRING_FILTER_FIELDS,
              RECIPE_INGREDIENT_DATE_FILTER_FIELDS,
              undefined,
              RECIPE_INGREDIENT_NUMBER_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          buildLocalizedTextFilterCondition(ingredient.name, 'contains', value),
          ilike(
            sql`${recipeIngredient.requiredQuantity}::text`,
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(recipeIngredient.createdAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(recipeIngredient.updatedAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );

    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({
          material: recipeIngredient,
          ingredient,
          unitPrice: unitPriceSql,
        })
        .from(recipeIngredient)
        .innerJoin(ingredient, eq(recipeIngredient.ingredientId, ingredient.id))
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(recipeIngredient)
        .innerJoin(ingredient, eq(recipeIngredient.ingredientId, ingredient.id))
        .where(where),
    ]);

    return { data: this.priced(rows, canReadPurchasing), total };
  }

  private async assertMenuItemInOrganization(
    organizationId: string,
    menuItemId: string | null | undefined,
  ): Promise<void> {
    if (!menuItemId) return;

    const [found] = await this.db
      .select({ id: menuItem.id })
      .from(menuItem)
      .innerJoin(menu, eq(menu.id, menuItem.menuId))
      .where(
        and(
          eq(menuItem.id, menuItemId),
          eq(menu.organizationId, organizationId),
        ),
      );
    if (!found) throw menuNotFoundError('menuItemNotFound');
  }

  private async assertSourceRecipeUpdate(
    recipeId: string,
    dto: UpdateRecipeDto,
  ): Promise<void> {
    const sourced = await this.db
      .select({ unitCode: ingredient.unitCode })
      .from(ingredient)
      .where(eq(ingredient.recipeId, recipeId));
    const code = sourceRecipeUpdateErrorCode(
      sourced.map(({ unitCode }) => unitCode),
      dto,
    );
    if (code) throw badRequestError(code);
  }

  private async assertMaterialNotSourced(
    recipeId: string,
    ingredientId: string | undefined,
  ): Promise<void> {
    if (!ingredientId) return;

    const [nested] = await this.db
      .select({ id: ingredient.id })
      .from(ingredient)
      .where(
        and(
          eq(ingredient.id, ingredientId),
          isNotNull(ingredient.recipeId),
          exists(
            this.db
              .select({ id: ingredient.id })
              .from(ingredient)
              .where(eq(ingredient.recipeId, recipeId)),
          ),
        ),
      );
    if (nested) throw badRequestError('sourceRecipeNested');
  }

  private async assertIngredientInRecipeOrganization(
    recipeId: string,
    ingredientId: string | undefined,
  ): Promise<void> {
    if (!ingredientId) return;

    const [found] = await this.db
      .select({ id: ingredient.id })
      .from(ingredient)
      .innerJoin(recipe, eq(recipe.organizationId, ingredient.organizationId))
      .where(and(eq(ingredient.id, ingredientId), eq(recipe.id, recipeId)));
    if (!found) throw notFoundError('ingredientNotFound');
  }

  // 同一食材重複成兩列時，consume() 會依每一列各扣一次庫存
  private async assertIngredientNotUsed(
    recipeId: string,
    ingredientId: string | undefined,
    exceptId?: string,
  ): Promise<void> {
    if (!ingredientId) return;

    const duplicates = await this.db
      .select({ id: recipeIngredient.id })
      .from(recipeIngredient)
      .where(
        and(
          eq(recipeIngredient.recipeId, recipeId),
          eq(recipeIngredient.ingredientId, ingredientId),
        ),
      );

    if (duplicates.some(({ id }) => id !== exceptId)) {
      throw conflictError('recipeIngredientExists');
    }
  }

  private async guardDuplicate<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isUniqueViolation(error))
        throw conflictError('recipeIngredientExists');
      if (isForeignKeyViolation(error))
        throw notFoundError(
          pgConstraint(error) === 'recipe_ingredient_recipe_id_recipe_id_fk'
            ? 'recipeNotFound'
            : 'ingredientNotFound',
        );
      throw error;
    }
  }

  async createIngredient(
    recipeId: string,
    { sortOrder, ...dto }: CreateRecipeIngredientDto,
  ): Promise<RecipeIngredientResponseDto> {
    await this.assertIngredientInRecipeOrganization(recipeId, dto.ingredientId);
    await this.assertMaterialNotSourced(recipeId, dto.ingredientId);
    await this.assertIngredientNotUsed(recipeId, dto.ingredientId);

    const [{ maxSortOrder }] = await this.db
      .select({ maxSortOrder: max(recipeIngredient.sortOrder) })
      .from(recipeIngredient)
      .where(eq(recipeIngredient.recipeId, recipeId));

    const [created] = await this.guardDuplicate(() =>
      this.db
        .insert(recipeIngredient)
        .values({
          ...dto,
          id: randomUUID(),
          recipeId,
          sortOrder: sortOrder ?? (maxSortOrder ?? -1) + 1,
        })
        .returning(),
    );

    return this.toMaterial(created.id);
  }

  async updateIngredient(
    recipeId: string,
    recipeIngredientId: string,
    dto: UpdateRecipeIngredientDto,
  ): Promise<RecipeIngredientResponseDto> {
    if (Object.values(dto).every((value) => value === undefined)) {
      const [current] = await this.db
        .select({ id: recipeIngredient.id })
        .from(recipeIngredient)
        .where(
          and(
            eq(recipeIngredient.id, recipeIngredientId),
            eq(recipeIngredient.recipeId, recipeId),
          ),
        );
      if (!current) throw notFoundError('recipeIngredientNotFound');

      return this.toMaterial(current.id);
    }

    await this.assertIngredientInRecipeOrganization(recipeId, dto.ingredientId);
    await this.assertMaterialNotSourced(recipeId, dto.ingredientId);
    await this.assertIngredientNotUsed(
      recipeId,
      dto.ingredientId,
      recipeIngredientId,
    );

    const [updated] = await this.guardDuplicate(() =>
      this.db
        .update(recipeIngredient)
        .set(dto)
        .where(
          and(
            eq(recipeIngredient.id, recipeIngredientId),
            eq(recipeIngredient.recipeId, recipeId),
          ),
        )
        .returning(),
    );
    if (!updated) throw notFoundError('recipeIngredientNotFound');

    return this.toMaterial(updated.id);
  }

  async removeIngredient(
    recipeId: string,
    recipeIngredientId: string,
  ): Promise<void> {
    const deleted = await this.db
      .delete(recipeIngredient)
      .where(
        and(
          eq(recipeIngredient.id, recipeIngredientId),
          eq(recipeIngredient.recipeId, recipeId),
        ),
      )
      .returning({ id: recipeIngredient.id });
    if (!deleted.length) throw notFoundError('recipeIngredientNotFound');
  }

  async removeIngredients(recipeId: string, ids: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const id of ids) {
        await startDeletedRecordBatch(tx);
        const deleted = await tx
          .delete(recipeIngredient)
          .where(
            and(
              eq(recipeIngredient.recipeId, recipeId),
              eq(recipeIngredient.id, id),
            ),
          )
          .returning({ id: recipeIngredient.id });
        if (!deleted.length) throw notFoundError('recipeIngredientNotFound');
      }
    });
  }

  async reorderIngredients(recipeId: string, ids: string[]): Promise<void> {
    await reorderSortOrders(
      this.db,
      recipeIngredient,
      ids,
      eq(recipeIngredient.recipeId, recipeId),
    );
  }

  private async toMaterial(
    recipeIngredientId: string,
  ): Promise<RecipeIngredientResponseDto> {
    const [row] = await this.db
      .select({ recipeId: recipeIngredient.recipeId })
      .from(recipeIngredient)
      .where(eq(recipeIngredient.id, recipeIngredientId));
    if (!row) throw notFoundError('recipeIngredientNotFound');

    const materials = await this.materialsOf([row.recipeId], true);
    const material = materials
      .get(row.recipeId)
      ?.find(({ id }) => id === recipeIngredientId);
    if (!material) throw notFoundError('recipeIngredientNotFound');

    return material;
  }

  private async toResponse(
    recipes: Recipe[],
    canReadPurchasing: boolean,
    loaded?: Map<string, RecipeIngredientResponseDto[]>,
  ): Promise<RecipeResponseDto[]> {
    const materials =
      loaded ??
      (await this.materialsOf(
        recipes.map(({ id }) => id),
        canReadPurchasing,
      ));
    const prices = await this.pricesOf(
      recipes.flatMap(({ menuItemId }) => menuItemId ?? []),
    );
    const menuItemNames = await this.menuItemNamesOf(
      recipes.flatMap(({ menuItemId }) => menuItemId ?? []),
    );
    const catalogModifierIds = await this.catalogModifierIdsOf(
      recipes.flatMap(({ modifierId }) => modifierId ?? []),
    );

    return recipes.map((row) => ({
      ...row,
      modifierId: row.modifierId
        ? (catalogModifierIds.get(row.modifierId) ?? row.modifierId)
        : null,
      ...(canReadPurchasing && {
        cost: totalCostOf(materials.get(row.id) ?? []),
      }),
      menuItemName: row.menuItemId
        ? (menuItemNames.get(row.menuItemId) ?? null)
        : null,
      price: row.menuItemId ? (prices.get(row.menuItemId) ?? null) : null,
    }));
  }

  async costsOf(recipeIds: string[]): Promise<Map<string, number | null>> {
    const materials = await this.materialsOf(recipeIds, true);

    return new Map(
      recipeIds.map((recipeId) => [
        recipeId,
        totalCostOf(materials.get(recipeId) ?? []),
      ]),
    );
  }

  private async materialsOf(
    recipeIds: string[],
    canReadPurchasing: boolean,
  ): Promise<Map<string, RecipeIngredientResponseDto[]>> {
    if (!recipeIds.length) return new Map();

    const rows = await this.db
      .select({
        material: recipeIngredient,
        ingredient,
        unitPrice: unitPriceSql,
      })
      .from(recipeIngredient)
      .innerJoin(ingredient, eq(recipeIngredient.ingredientId, ingredient.id))
      .where(inArray(recipeIngredient.recipeId, recipeIds))
      .orderBy(
        asc(recipeIngredient.sortOrder),
        asc(recipeIngredient.createdAt),
      );

    const priced = this.priced(rows, canReadPurchasing);

    const materials = new Map<string, RecipeIngredientResponseDto[]>();
    for (const material of priced) {
      const list = materials.get(material.recipeId) ?? [];

      list.push(material);
      materials.set(material.recipeId, list);
    }

    return materials;
  }

  private priced(
    rows: {
      material: RecipeIngredient;
      ingredient: Ingredient;
      unitPrice: number | null;
    }[],
    canReadPurchasing: boolean,
  ): RecipeIngredientResponseDto[] {
    return rows.map(({ material, ingredient: source, unitPrice }) => {
      return {
        ...material,
        ...(canReadPurchasing && {
          cost:
            unitPrice === null
              ? null
              : Number(material.requiredQuantity) * unitPrice,
          unitPrice,
        }),
        approximatePieces: approximatePiecesOf(
          material.requiredQuantity,
          source,
        ),
        ingredientName: source.name,
        unitCode: source.unitCode,
      };
    });
  }

  private async pricesOf(
    menuItemIds: string[],
  ): Promise<Map<string, number | null>> {
    if (!menuItemIds.length) return new Map();

    const offers = await this.db
      .select({
        menuItemId: offer.menuItemId,
        price: sql<
          string | null
        >`coalesce(${offer.price}, ${catalogItem.suggestedPrice})`,
      })
      .from(offer)
      .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
      .leftJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
      .where(inArray(offer.menuItemId, menuItemIds))
      .orderBy(asc(offer.createdAt), asc(offer.id));

    const prices = new Map<string, number | null>();
    for (const row of offers) {
      if (row.menuItemId && !prices.has(row.menuItemId))
        prices.set(row.menuItemId, row.price ? Number(row.price) : null);
    }

    return prices;
  }

  private async catalogModifierIdsOf(
    modifierIds: string[],
  ): Promise<Map<string, string>> {
    if (!modifierIds.length) return new Map();

    const rows = await this.db
      .select({
        id: modifier.id,
        catalogModifierId: modifier.catalogModifierId,
      })
      .from(modifier)
      .where(inArray(modifier.id, modifierIds));

    return new Map(
      rows.map(({ id, catalogModifierId }) => [id, catalogModifierId]),
    );
  }

  private async menuItemNamesOf(
    menuItemIds: string[],
  ): Promise<Map<string, LocalizedText>> {
    if (!menuItemIds.length) return new Map();

    const rows = await this.db
      .select({ id: menuItem.id, name: catalogItem.name })
      .from(menuItem)
      .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
      .where(inArray(menuItem.id, menuItemIds));

    return new Map(rows.map(({ id, name }) => [id, name]));
  }
}
