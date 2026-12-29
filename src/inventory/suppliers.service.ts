import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  and,
  asc,
  count,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { deleteRetainingReferences } from '../deleted-records/set-null-references.js';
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
import { isForeignKeyViolation } from '../common/utils/pg-errors.js';
import { ingredient, supplier } from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  CreateSupplierDto,
  UpdateSupplierDto,
} from './dto/create-supplier.dto.js';
import {
  SUPPLIER_BOOLEAN_FILTER_FIELDS,
  SUPPLIER_DATE_FILTER_FIELDS,
  SUPPLIER_ENUM_FILTER_FIELDS,
  SUPPLIER_NUMBER_FILTER_FIELDS,
  SUPPLIER_STRING_FILTER_FIELDS,
  SupplierPaginationQueryDto,
} from './dto/supplier-pagination-query.dto.js';
import {
  SupplierIngredientResponseDto,
  SupplierResponseDto,
} from './dto/supplier-response.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { baseQuantityOf } from './pricing.js';

type Tx = Pick<DrizzleDB, 'insert' | 'select' | 'update'>;

const SUPPLIER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  telephone: 'last',
  email: 'last',
  leadDays: 'last',
  url: 'last',
  note: 'last',
  taxId: 'last',
  paymentTerms: 'last',
};

const throwHasBills = (error: unknown): never => {
  throw isForeignKeyViolation(error)
    ? conflictError('supplierHasBills')
    : error;
};

@Injectable()
export class SuppliersService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ingredientPriceHistoryService: IngredientPriceHistoryService,
  ) {}

  async findAll(
    organizationId: string,
    query: SupplierPaginationQueryDto = {},
  ): Promise<{ data: SupplierResponseDto[]; total: number }> {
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

    const fieldMap: Record<string, Column | SQL> = {
      name: supplier.name,
      telephone: supplier.telephone,
      email: supplier.email,
      leadDays: supplier.leadDays,
      url: supplier.url,
      note: supplier.note,
      uniformInvoice: supplier.uniformInvoice,
      taxId: supplier.taxId,
      paymentTerms: supplier.paymentTerms,
      createdAt: supplier.createdAt,
      updatedAt: supplier.updatedAt,
    };

    const orderBy = sortBy
      ? [
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            SUPPLIER_SORT_NULLS[sortBy],
          ),
          asc(supplier.id),
        ]
      : [asc(supplier.name), asc(supplier.id)];

    const where = and(
      eq(supplier.organizationId, organizationId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            SUPPLIER_STRING_FILTER_FIELDS,
            SUPPLIER_DATE_FILTER_FIELDS,
            SUPPLIER_ENUM_FILTER_FIELDS,
            SUPPLIER_NUMBER_FILTER_FIELDS,
            [],
            [],
            SUPPLIER_BOOLEAN_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: SUPPLIER_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(supplier.name, `%${escapeLike(value)}%`),
          ilike(supplier.telephone, `%${escapeLike(value)}%`),
          ilike(supplier.email, `%${escapeLike(value)}%`),
          ilike(supplier.url, `%${escapeLike(value)}%`),
          ilike(supplier.note, `%${escapeLike(value)}%`),
          ilike(supplier.taxId, `%${escapeLike(value)}%`),
          inArray(
            supplier.id,
            this.db
              .select({ id: ingredient.supplierId })
              .from(ingredient)
              .where(
                and(
                  eq(ingredient.organizationId, organizationId),
                  buildLocalizedTextFilterCondition(
                    ingredient.name,
                    'contains',
                    value,
                  ),
                ),
              ),
          ),
          ilike(localTimeText(supplier.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(supplier.updatedAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.db.query.supplier.findMany({ where, orderBy, limit, offset }),
      this.db.select({ total: count() }).from(supplier).where(where),
    ]);

    const ingredients = await this.ingredientsOf(data.map(({ id }) => id));

    return {
      data: data.map((row) => ({
        ...row,
        ingredients: ingredients.get(row.id) ?? [],
      })),
      total,
    };
  }

  private async ingredientsOf(
    supplierIds: string[],
  ): Promise<Map<string, SupplierIngredientResponseDto[]>> {
    if (!supplierIds.length) return new Map();

    const rows = await this.db
      .select({
        id: ingredient.id,
        eligibleQuantity: ingredient.eligibleQuantity,
        eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
        inventoryLevel: ingredient.inventoryLevel,
        inventoryLevelUnitText: ingredient.inventoryLevelUnitText,
        name: ingredient.name,
        price: ingredient.price,
        priceCurrency: organization.currency,
        supplierId: ingredient.supplierId,
        unitCode: ingredient.unitCode,
        unlimitedStock: ingredient.unlimitedStock,
      })
      .from(ingredient)
      .innerJoin(organization, eq(organization.id, ingredient.organizationId))
      .where(inArray(ingredient.supplierId, supplierIds))
      .orderBy(
        asc(
          localizedTextSql(
            ingredient.name,
            toLanguage(I18nContext.current()?.lang),
          ),
        ),
      );

    const ingredients = new Map<string, SupplierIngredientResponseDto[]>();
    for (const {
      eligibleQuantity,
      eligibleQuantityUnitCode,
      supplierId,
      ...row
    } of rows) {
      if (!supplierId) continue;

      ingredients.set(supplierId, [
        ...(ingredients.get(supplierId) ?? []),
        {
          ...row,
          packageBaseQuantity: baseQuantityOf({
            eligibleQuantity,
            eligibleQuantityUnitCode,
          }),
          packageQuantity: eligibleQuantity,
          packageUnitCode: eligibleQuantityUnitCode,
        },
      ]);
    }

    return ingredients;
  }

  async findOne(supplierId: string): Promise<SupplierResponseDto> {
    const row = await this.db.query.supplier.findFirst({
      where: eq(supplier.id, supplierId),
    });
    if (!row) throw notFoundError('supplierNotFound');

    return this.withIngredients(row);
  }

  async create(
    organizationId: string,
    { ingredientIds, ...dto }: CreateSupplierDto,
    createdBy?: string,
  ): Promise<SupplierResponseDto> {
    await this.assertIngredientsInOrganization(ingredientIds, organizationId);

    const created = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(supplier)
        .values({ ...dto, id: randomUUID(), organizationId })
        .returning();

      if (ingredientIds)
        await this.bindIngredients(tx, row.id, ingredientIds, createdBy);

      return row;
    });

    return this.withIngredients(created);
  }

  async update(
    supplierId: string,
    { ingredientIds, ...dto }: UpdateSupplierDto,
    createdBy?: string,
  ): Promise<SupplierResponseDto> {
    const [existing] = await this.db
      .select({ organizationId: supplier.organizationId })
      .from(supplier)
      .where(eq(supplier.id, supplierId));
    if (!existing) throw notFoundError('supplierNotFound');

    await this.assertIngredientsInOrganization(
      ingredientIds,
      existing.organizationId,
      supplierId,
    );

    const updated = await this.db.transaction(async (tx) => {
      const [row] =
        Object.keys(dto).length || ingredientIds
          ? await tx
              .update(supplier)
              .set({ ...dto, updatedAt: new Date() })
              .where(eq(supplier.id, supplierId))
              .returning()
          : await tx.select().from(supplier).where(eq(supplier.id, supplierId));
      if (!row) throw notFoundError('supplierNotFound');

      if (ingredientIds)
        await this.bindIngredients(tx, supplierId, ingredientIds, createdBy);

      return row;
    });

    return this.withIngredients(updated);
  }

  private async withIngredients(
    row: typeof supplier.$inferSelect,
  ): Promise<SupplierResponseDto> {
    const ingredients = await this.ingredientsOf([row.id]);

    return { ...row, ingredients: ingredients.get(row.id) ?? [] };
  }

  private async assertIngredientsInOrganization(
    ingredientIds: string[] | undefined,
    organizationId: string,
    supplierId?: string,
  ): Promise<void> {
    const unique = [...new Set(ingredientIds)];
    if (!unique.length) return;

    const found = await this.db
      .select({
        recipeId: ingredient.recipeId,
        supplierId: ingredient.supplierId,
      })
      .from(ingredient)
      .where(
        and(
          inArray(ingredient.id, unique),
          eq(ingredient.organizationId, organizationId),
        ),
      );
    if (found.length !== unique.length)
      throw notFoundError('ingredientNotFound');
    if (found.some((row) => row.recipeId && row.supplierId !== supplierId))
      throw badRequestError('purchaseFieldsOnSourcedIngredient');
  }

  private async bindIngredients(
    tx: Tx,
    supplierId: string,
    ingredientIds: string[],
    createdBy?: string,
  ): Promise<void> {
    const unbound = await tx
      .update(ingredient)
      .set({ supplierId: null })
      .where(
        and(
          eq(ingredient.supplierId, supplierId),
          ingredientIds.length
            ? notInArray(ingredient.id, ingredientIds)
            : undefined,
        ),
      )
      .returning();

    const bound = ingredientIds.length
      ? await tx
          .update(ingredient)
          .set({ supplierId })
          .where(
            and(
              inArray(ingredient.id, ingredientIds),
              or(
                isNull(ingredient.supplierId),
                ne(ingredient.supplierId, supplierId),
              ),
            ),
          )
          .returning()
      : [];

    for (const row of [...unbound, ...bound])
      await this.ingredientPriceHistoryService.record(tx, row, createdBy);
  }

  async remove(supplierId: string): Promise<void> {
    const deleted = await this.db
      .transaction((tx) =>
        deleteRetainingReferences(tx, 'supplier', supplierId, () =>
          tx
            .delete(supplier)
            .where(eq(supplier.id, supplierId))
            .returning({ id: supplier.id }),
        ),
      )
      .catch(throwHasBills);
    if (!deleted.length) throw notFoundError('supplierNotFound');
  }

  async removeMany(organizationId: string, ids: string[]): Promise<void> {
    await this.db
      .transaction(async (tx) => {
        for (const id of ids) {
          await startDeletedRecordBatch(tx);
          const deleted = await deleteRetainingReferences(
            tx,
            'supplier',
            id,
            () =>
              tx
                .delete(supplier)
                .where(
                  and(
                    eq(supplier.organizationId, organizationId),
                    eq(supplier.id, id),
                  ),
                )
                .returning({ id: supplier.id }),
          );
          if (!deleted.length) throw notFoundError('supplierNotFound');
        }
      })
      .catch(throwHasBills);
  }
}
