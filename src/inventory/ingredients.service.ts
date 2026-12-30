import { Inject, Injectable } from '@nestjs/common';

import { randomUUID } from 'crypto';
import {
  and,
  asc,
  count,
  eq,
  ilike,
  isNotNull,
  isNull,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { I18nContext } from 'nestjs-i18n';

import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { COMPATIBLE_UNIT_CODES } from '../common/constants/units.js';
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
import { getOrganizationCurrency } from '../common/utils/organizations.js';
import { isForeignKeyViolation } from '../common/utils/pg-errors.js';
import { reorderSortOrders } from '../common/utils/sort-order.js';
import type { LocalizedText } from '../db/schema/enums.js';
import {
  ingredient,
  inventoryLot,
  inventoryTransfer,
  inventoryTransferItem,
  LABELED_ANIMALS,
  recipe,
  recipeIngredient,
  supplier,
  type AnimalOrigins,
  type Ingredient,
  type UnitCode,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { withImageUrl } from '../images/image-url.js';

import {
  AnimalOriginsDto,
  CreateIngredientDto,
  PURCHASED_FIELDS,
  UpdateIngredientDto,
} from './dto/create-ingredient.dto.js';
import {
  INGREDIENT_DATE_FILTER_FIELDS,
  INGREDIENT_ENUM_FILTER_FIELDS,
  INGREDIENT_NUMBER_FILTER_FIELDS,
  INGREDIENT_STRING_FILTER_FIELDS,
  IngredientPaginationQueryDto,
} from './dto/ingredient-pagination-query.dto.js';
import { IngredientResponseDto } from './dto/ingredient-response.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import {
  pieceErrorCode,
  sourcedIngredientFieldErrors,
} from './ingredient-rules.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { lowStockSql } from './low-stock.js';
import {
  packageBaseQuantitySql,
  pricingOf,
  unitPriceOf,
  unitPriceSql,
} from './pricing.js';
import { sourceRecipeErrorCode } from './recipe-rules.js';

const trackedOnly = (column: Column) =>
  sql`case when ${ingredient.unlimitedStock} then null else ${column} end`;

const INGREDIENT_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  brand: 'last',
  supplierName: 'last',
  note: 'last',
  inventoryLevel: 'highest',
  lowStockThreshold: 'last',
  price: 'last',
  eligibleQuantity: 'last',
  unitPrice: 'last',
};

const PURCHASING_FIELDS = [
  'price',
  'unitPrice',
  'supplierId',
  'supplierName',
  'url',
];

const omitPurchasing = (dto: IngredientResponseDto): IngredientResponseDto =>
  Object.assign(dto, {
    price: undefined,
    supplierId: undefined,
    supplierName: undefined,
    unitPrice: undefined,
    url: undefined,
  });

// 自製半成品的標示由來源食譜推算，所以只存預設值
const UNLABELED = {
  allergens: [],
  animalOrigins: null,
  containsEgg: false,
  containsFivePungent: false,
  containsMeat: false,
  containsMilk: false,
  geneticallyModified: false,
  labelsConfirmed: false,
} satisfies Partial<Ingredient>;

const animalOriginsOf = (
  origins: AnimalOriginsDto | null | undefined,
): AnimalOrigins | null | undefined => {
  if (origins === undefined) return undefined;
  const entries = LABELED_ANIMALS.flatMap((animal) => {
    const countries = origins?.[animal];

    return countries ? [[animal, countries] as const] : [];
  });

  return entries.length ? Object.fromEntries(entries) : null;
};

const isMissingLabels = (row: Ingredient) =>
  !row.recipeId && !row.labelsConfirmed;

@Injectable()
export class IngredientsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
    private readonly ingredientPriceHistoryService: IngredientPriceHistoryService,
    private readonly imageStorage: ImageStorageService,
  ) {}

  async findAll(
    organizationId: string,
    query: IngredientPaginationQueryDto = {},
    canReadPurchasing = true,
  ): Promise<{ data: IngredientResponseDto[]; total: number }> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      labelsMissing,
      lowStock,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;
    // 成本欄位剝掉後仍能被排序與篩選反推，兩條路要一起封
    if (
      !canReadPurchasing &&
      [sortBy, filterField].some(
        (field) => field && PURCHASING_FIELDS.includes(field),
      )
    )
      throw accessForbiddenError();

    const priceCurrency = await getOrganizationCurrency(
      this.db,
      organizationId,
    );

    const supplierName = sql`(select ${supplier.name} from ${supplier} where ${supplier.id} = ${ingredient.supplierId})`;

    const fieldMap: Record<string, Column | SQL> = {
      brand: ingredient.brand,
      supplierName,
      note: ingredient.note,
      unitCode: sql`${ingredient.unitCode}::text`,
      inventoryLevel: trackedOnly(ingredient.inventoryLevel),
      lowStockThreshold: trackedOnly(ingredient.lowStockThreshold),
      createdAt: ingredient.createdAt,
      updatedAt: ingredient.updatedAt,
      price: ingredient.price,
      eligibleQuantity: packageBaseQuantitySql,
      unitPrice: unitPriceSql,
    };

    const localizedName = localizedTextSql(
      ingredient.name,
      toLanguage(I18nContext.current()?.lang),
    );
    const orderBy = sortBy
      ? [
          orderByDirection(
            sortBy === 'name' ? localizedName : fieldMap[sortBy],
            sortDirection,
            INGREDIENT_SORT_NULLS[sortBy],
          ),
          asc(ingredient.id),
        ]
      : [asc(ingredient.sortOrder), asc(localizedName), asc(ingredient.id)];

    const where = and(
      eq(ingredient.organizationId, organizationId),
      lowStock ? lowStockSql : undefined,
      labelsMissing
        ? and(
            isNull(ingredient.recipeId),
            eq(ingredient.labelsConfirmed, false),
          )
        : undefined,
      filterField === 'name' && filterOperator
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
              INGREDIENT_STRING_FILTER_FIELDS,
              INGREDIENT_DATE_FILTER_FIELDS,
              INGREDIENT_ENUM_FILTER_FIELDS,
              INGREDIENT_NUMBER_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        enumFields: INGREDIENT_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          buildLocalizedTextFilterCondition(ingredient.name, 'contains', value),
          ilike(ingredient.brand, `%${escapeLike(value)}%`),
          ...(canReadPurchasing
            ? [
                ilike(supplierName, `%${escapeLike(value)}%`),
                ilike(ingredient.url, `%${escapeLike(value)}%`),
              ]
            : []),
          ilike(ingredient.note, `%${escapeLike(value)}%`),
          ilike(
            sql`(${trackedOnly(ingredient.inventoryLevel)})::text`,
            `%${escapeLike(value)}%`,
          ),
          ilike(
            sql`(${trackedOnly(ingredient.lowStockThreshold)})::text`,
            `%${escapeLike(value)}%`,
          ),
          ilike(localTimeText(ingredient.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(ingredient.updatedAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({
          ingredient,
          supplierName: supplier.name,
          recipeName: recipe.name,
          unitPrice: unitPriceSql,
        })
        .from(ingredient)
        .leftJoin(supplier, eq(supplier.id, ingredient.supplierId))
        .leftJoin(recipe, eq(recipe.id, ingredient.recipeId))
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(ingredient).where(where),
    ]);

    return {
      data: rows.map(
        ({ ingredient: row, supplierName: name, recipeName, unitPrice }) => {
          const dto = {
            ...withImageUrl(row),
            labelsMissing: isMissingLabels(row),
            supplierName: name,
            recipeName,
            priceCurrency,
            ...pricingOf(row, unitPrice),
          };

          return canReadPurchasing ? dto : omitPurchasing(dto);
        },
      ),
      total,
    };
  }

  async reorder(organizationId: string, ids: string[]): Promise<void> {
    await reorderSortOrders(
      this.db,
      ingredient,
      ids,
      eq(ingredient.organizationId, organizationId),
    );
  }

  private async supplierNameOf(
    supplierId: string | null,
  ): Promise<string | null> {
    if (!supplierId) return null;

    const [found] = await this.db
      .select({ name: supplier.name })
      .from(supplier)
      .where(eq(supplier.id, supplierId));

    return found?.name ?? null;
  }

  private async recipeNameOf(
    recipeId: string | null,
  ): Promise<LocalizedText | null> {
    if (!recipeId) return null;

    const [found] = await this.db
      .select({ name: recipe.name })
      .from(recipe)
      .where(eq(recipe.id, recipeId));

    return found?.name ?? null;
  }

  async findOne(
    ingredientId: string,
    canReadPurchasing = true,
  ): Promise<IngredientResponseDto> {
    const [selected] = await this.db
      .select({ found: ingredient, unitPrice: unitPriceSql })
      .from(ingredient)
      .where(eq(ingredient.id, ingredientId));
    if (!selected) throw notFoundError('ingredientNotFound');
    const { found, unitPrice } = selected;

    const [supplierName, recipeName, priceCurrency] = await Promise.all([
      this.supplierNameOf(found.supplierId),
      this.recipeNameOf(found.recipeId),
      getOrganizationCurrency(this.db, found.organizationId),
    ]);

    const dto = {
      ...withImageUrl(found),
      labelsMissing: isMissingLabels(found),
      supplierName,
      recipeName,
      priceCurrency,
      ...pricingOf(found, unitPrice),
    };

    return canReadPurchasing ? dto : omitPurchasing(dto);
  }

  async create(
    organizationId: string,
    {
      animalOrigins,
      inventoryLevel,
      transactionNote,
      ...rest
    }: CreateIngredientDto,
    createdBy?: string,
  ): Promise<IngredientResponseDto> {
    const dto = { ...rest, animalOrigins: animalOriginsOf(animalOrigins) };
    if (dto.recipeId) this.assertSourcedFields(dto);
    const priceCurrency = await getOrganizationCurrency(
      this.db,
      organizationId,
    );

    this.assertCompatibleUnitCode(dto);
    this.assertPieces(dto);
    await this.assertSupplierInOrganization(dto.supplierId, organizationId);
    if (dto.recipeId)
      await this.assertSourceRecipe(organizationId, dto.recipeId, dto.unitCode);
    this.imageStorage.requireUploaded('ingredient', dto.image);

    const created = await this.db.transaction(async (tx) => {
      await tx
        .update(ingredient)
        .set({ sortOrder: sql`${ingredient.sortOrder} + 1` })
        .where(eq(ingredient.organizationId, organizationId));

      const [row] = await tx
        .insert(ingredient)
        .values({ ...dto, id: randomUUID(), organizationId, sortOrder: 0 })
        .returning();
      await this.ingredientPriceHistoryService.record(tx, row, createdBy);
      const unitPrice = await unitPriceOf(tx, row.id);

      if (!inventoryLevel || !Number(inventoryLevel))
        return { ...row, unitPrice };

      await this.inventoryTransactionsService.recordCount(
        row.id,
        { inventoryLevel, note: transactionNote },
        tx,
        createdBy,
        { openingStock: true },
      );

      return { ...row, inventoryLevel, unitPrice };
    });

    return {
      ...withImageUrl(created),
      labelsMissing: isMissingLabels(created),
      supplierName: await this.supplierNameOf(created.supplierId),
      recipeName: await this.recipeNameOf(created.recipeId),
      priceCurrency,
      ...pricingOf(created, created.unitPrice),
    };
  }

  async update(
    ingredientId: string,
    {
      animalOrigins,
      inventoryLevel,
      transactionNote,
      ...rest
    }: UpdateIngredientDto,
    createdBy?: string,
  ): Promise<IngredientResponseDto> {
    const dto = { ...rest, animalOrigins: animalOriginsOf(animalOrigins) };
    if (dto.animalOrigins === undefined) delete dto.animalOrigins;
    const [existing] = await this.db
      .select({
        eligibleQuantity: ingredient.eligibleQuantity,
        eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
        organizationId: ingredient.organizationId,
        pieceUnitText: ingredient.pieceUnitText,
        pieceWeight: ingredient.pieceWeight,
        price: ingredient.price,
        priceCurrency: organization.currency,
        recipeId: ingredient.recipeId,
        supplierId: ingredient.supplierId,
        unitCode: ingredient.unitCode,
        unlimitedStock: ingredient.unlimitedStock,
      })
      .from(ingredient)
      .innerJoin(organization, eq(organization.id, ingredient.organizationId))
      .where(eq(ingredient.id, ingredientId));
    if (!existing) throw notFoundError('ingredientNotFound');

    const merged = { ...existing, ...dto };
    const linking = Boolean(dto.recipeId);
    if (merged.recipeId) {
      this.assertSourcedFields(dto);
    } else if (
      existing.recipeId &&
      (!merged.price ||
        !merged.eligibleQuantity ||
        !merged.eligibleQuantityUnitCode)
    )
      throw badRequestError('packageRequired');

    if (!linking) this.assertCompatibleUnitCode(merged);
    this.assertPieces(merged);
    await this.assertSupplierInOrganization(
      dto.supplierId,
      existing.organizationId,
    );
    const { recipeId } = merged;
    if (recipeId && (linking || dto.unitCode))
      await this.assertSourceRecipe(
        existing.organizationId,
        recipeId,
        dto.unitCode ?? existing.unitCode,
        ingredientId,
      );
    this.imageStorage.requireUploaded('ingredient', dto.image);

    const counted = await this.db.transaction(async (tx) => {
      const [row] = Object.keys(dto).length
        ? await tx
            .update(ingredient)
            .set(
              linking
                ? {
                    ...dto,
                    ...UNLABELED,
                    eligibleQuantity: null,
                    eligibleQuantityUnitCode: null,
                    openedShelfLifeDays: null,
                    price: null,
                    shelfLifeDays: null,
                    supplierId: null,
                  }
                : dto,
            )
            .where(eq(ingredient.id, ingredientId))
            .returning()
        : await tx
            .select()
            .from(ingredient)
            .where(eq(ingredient.id, ingredientId))
            .for('update');
      if (!row) throw notFoundError('ingredientNotFound');
      if (
        existing.unitCode !== row.unitCode &&
        (await this.hasHeldLot(tx, row.id))
      )
        throw conflictError('unitCodeWithHeldLot');
      if (existing.unitCode !== row.unitCode)
        await this.assertNotInTransit(tx, row.id);
      if (PURCHASED_FIELDS.some((field) => dto[field] !== undefined))
        await this.ingredientPriceHistoryService.record(tx, row, createdBy);
      const unitPrice = await unitPriceOf(tx, row.id);

      const replaceLots =
        existing.unitCode !== row.unitCode ||
        (existing.unlimitedStock && !row.unlimitedStock);

      // 帳上數量要拿交易內鎖定的值比，交易外讀到的可能已被出餐扣庫存蓋過
      if (
        inventoryLevel == null ||
        (!replaceLots && Number(inventoryLevel) === Number(row.inventoryLevel))
      )
        return { ...row, unitPrice, lowStock: [] };

      const { lowStock } = await this.inventoryTransactionsService.recordCount(
        row.id,
        { inventoryLevel, note: transactionNote },
        tx,
        createdBy,
        { replaceLots },
      );

      return { ...row, inventoryLevel, unitPrice, lowStock };
    });
    const { lowStock, ...updated } = counted;
    this.inventoryTransactionsService.notifyLowStock(
      updated.organizationId,
      lowStock,
    );

    return {
      ...withImageUrl(updated),
      labelsMissing: isMissingLabels(updated),
      supplierName: await this.supplierNameOf(updated.supplierId),
      recipeName: await this.recipeNameOf(updated.recipeId),
      priceCurrency: existing.priceCurrency,
      ...pricingOf(updated, updated.unitPrice),
    };
  }

  async remove(ingredientId: string): Promise<void> {
    await this.assertNotInTransit(this.db, ingredientId);
    const deleted = await this.guardInUse(() =>
      this.db
        .delete(ingredient)
        .where(eq(ingredient.id, ingredientId))
        .returning({ id: ingredient.id }),
    );
    if (!deleted.length) throw notFoundError('ingredientNotFound');
  }

  async removeMany(organizationId: string, ids: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const id of ids) {
        await this.assertNotInTransit(tx, id);
        await startDeletedRecordBatch(tx);
        const deleted = await this.guardInUse(() =>
          tx
            .delete(ingredient)
            .where(
              and(
                eq(ingredient.organizationId, organizationId),
                eq(ingredient.id, id),
              ),
            )
            .returning({ id: ingredient.id }),
        );
        if (!deleted.length) throw notFoundError('ingredientNotFound');
      }
    });
  }

  private async hasHeldLot(
    tx: Pick<DrizzleDB, 'select'>,
    ingredientId: string,
  ): Promise<boolean> {
    const held = await tx
      .select({ id: inventoryLot.id })
      .from(inventoryLot)
      .where(
        and(
          eq(inventoryLot.ingredientId, ingredientId),
          isNotNull(inventoryLot.heldAt),
        ),
      )
      .limit(1);

    return held.length > 0;
  }

  private async assertNotInTransit(
    db: Pick<DrizzleDB, 'select'>,
    ingredientId: string,
  ): Promise<void> {
    const [inTransit] = await db
      .select({ id: inventoryTransferItem.id })
      .from(inventoryTransferItem)
      .innerJoin(
        inventoryTransfer,
        eq(inventoryTransfer.id, inventoryTransferItem.transferId),
      )
      .where(
        and(
          eq(inventoryTransferItem.ingredientId, ingredientId),
          eq(inventoryTransfer.status, 'inTransit'),
        ),
      )
      .limit(1);
    if (inTransit) throw conflictError('ingredientInTransit');
  }

  private async guardInUse<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflictError('ingredientInUse');
      throw error;
    }
  }

  private async assertSupplierInOrganization(
    supplierId: string | null | undefined,
    organizationId: string,
  ): Promise<void> {
    if (!supplierId) return;

    const [found] = await this.db
      .select({ id: supplier.id })
      .from(supplier)
      .where(
        and(
          eq(supplier.id, supplierId),
          eq(supplier.organizationId, organizationId),
        ),
      );
    if (!found) throw notFoundError('supplierNotFound');
  }

  private assertSourcedFields(
    fields: Parameters<typeof sourcedIngredientFieldErrors>[0],
  ): void {
    const [invalid] = sourcedIngredientFieldErrors(fields);
    if (invalid) throw badRequestError(invalid.code);
  }

  private assertPieces(fields: Parameters<typeof pieceErrorCode>[0]): void {
    const code = pieceErrorCode(fields);
    if (code) throw badRequestError(code);
  }

  private async assertSourceRecipe(
    organizationId: string,
    recipeId: string,
    unitCode: UnitCode,
    ingredientId?: string,
  ): Promise<void> {
    const [found] = await this.db
      .select({
        menuItemId: recipe.menuItemId,
        modifierId: recipe.modifierId,
        recipeYieldQuantity: recipe.recipeYieldQuantity,
        recipeYieldUnitCode: recipe.recipeYieldUnitCode,
      })
      .from(recipe)
      .where(
        and(eq(recipe.id, recipeId), eq(recipe.organizationId, organizationId)),
      );
    if (!found) throw notFoundError('recipeNotFound');

    const code = sourceRecipeErrorCode(found, unitCode);
    if (code) throw badRequestError(code);

    const sourceOf = alias(ingredient, 'source_of');
    const [nested] = await this.db
      .select({ id: recipeIngredient.id })
      .from(recipeIngredient)
      .innerJoin(ingredient, eq(ingredient.id, recipeIngredient.ingredientId))
      .where(
        or(
          and(
            eq(recipeIngredient.recipeId, recipeId),
            isNotNull(ingredient.recipeId),
          ),
          ingredientId
            ? and(
                eq(recipeIngredient.ingredientId, ingredientId),
                or(
                  eq(recipeIngredient.recipeId, recipeId),
                  sql`exists (select 1 from ${ingredient} as ${sourceOf} where ${sourceOf.recipeId} = ${recipeIngredient.recipeId})`,
                ),
              )
            : undefined,
        ),
      )
      .limit(1);
    if (nested) throw badRequestError('sourceRecipeNested');
  }

  private assertCompatibleUnitCode({
    eligibleQuantityUnitCode,
    unitCode,
  }: Partial<Pick<Ingredient, 'eligibleQuantityUnitCode' | 'unitCode'>>): void {
    if (!eligibleQuantityUnitCode || !unitCode) return;

    if (!COMPATIBLE_UNIT_CODES[unitCode].includes(eligibleQuantityUnitCode)) {
      throw badRequestError('packageUnitIncompatible');
    }
  }
}
