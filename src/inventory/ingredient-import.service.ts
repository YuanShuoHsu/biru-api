import { Inject, Injectable } from '@nestjs/common';
import { PickType } from '@nestjs/swagger';
import { IsBoolean, ValidateIf } from 'class-validator';
import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';

import { COMPATIBLE_UNIT_CODES } from '../common/constants/units.js';
import type { ImportResultDto } from '../common/dto/csv-import.dto.js';
import {
  csvBoolean,
  csvInteger,
  csvLocalizedColumns,
  csvLocalizedText,
  importResult,
  importRowError,
  insertImportAudit,
  planImportRows,
  validateCsvRows,
  type CsvRecord,
  type ImportActor,
} from '../common/utils/csv-import.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
  supplier,
  type UnitCode,
} from '../db/schema/inventory.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { localize } from '../menus/menus-public.service.js';
import { toCsv } from '../reports/report-csv.service.js';

import {
  CreateIngredientDto,
  IsCountryCodes,
} from './dto/create-ingredient.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { sourcedIngredientFieldErrors } from './ingredient-rules.js';
import { inventoryRowError, notFoundError } from './inventory-errors.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { sourceRecipeErrorCode } from './recipe-rules.js';

const LABEL_FLAGS = [
  'geneticallyModified',
  'containsMeat',
  'containsEgg',
  'containsMilk',
  'containsFivePungent',
  'labelsConfirmed',
] as const;

const LABEL_LISTS = ['porkOrigins', 'beefOrigins', 'allergens'] as const;

class IngredientImportDto extends PickType(CreateIngredientDto, [
  'name',
  'brand',
  'unitCode',
  'price',
  'eligibleQuantity',
  'eligibleQuantityUnitCode',
  'lowStockThreshold',
  'shelfLifeDays',
  'openedShelfLifeDays',
  'unlimitedStock',
  'inventoryLevel',
  'inventoryLevelUnitText',
  'url',
  'note',
  'allergens',
  ...LABEL_FLAGS,
] as const) {
  @IsCountryCodes()
  porkOrigins?: string[];

  @IsCountryCodes()
  beefOrigins?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  sourced?: boolean;

  @ValidateIf(({ sourced }: IngredientImportDto) => sourced !== true)
  price?: string;

  @ValidateIf(({ sourced }: IngredientImportDto) => sourced !== true)
  eligibleQuantity?: string;

  @ValidateIf(({ sourced }: IngredientImportDto) => sourced !== true)
  eligibleQuantityUnitCode?: UnitCode;
}

const NAME_PREFIX = 'name.';

const MATCHED_NAME_COLUMN = `${NAME_PREFIX}zh-TW`;

export const INGREDIENT_IMPORT_COLUMNS = [
  ...csvLocalizedColumns(NAME_PREFIX),
  'brand',
  'supplier',
  'recipe',
  'unitCode',
  'price',
  'eligibleQuantity',
  'eligibleQuantityUnitCode',
  'lowStockThreshold',
  'shelfLifeDays',
  'openedShelfLifeDays',
  'unlimitedStock',
  'inventoryLevel',
  'inventoryLevelUnitText',
  'url',
  'note',
  ...LABEL_LISTS,
  ...LABEL_FLAGS,
];

const listOf = (cell: string) => cell.split(/[\s,、;；]+/).filter(Boolean);

const LABEL_COLUMNS = new Set<string>([...LABEL_LISTS, ...LABEL_FLAGS]);

const toPlain = (csvRecord: CsvRecord, sourced: boolean) => {
  const {
    recipe: _,
    supplier: __,
    shelfLifeDays,
    openedShelfLifeDays,
    unlimitedStock,
    ...record
  } = csvRecord;
  const name = csvLocalizedText(record, NAME_PREFIX);

  return {
    ...(sourced && { sourced }),
    ...Object.fromEntries(
      Object.entries(record)
        .filter(
          ([key]) => !key.startsWith(NAME_PREFIX) && !LABEL_COLUMNS.has(key),
        )
        .map(([key, value]) => [key, value || null]),
    ),
    ...Object.fromEntries([
      ...LABEL_LISTS.flatMap((key) =>
        record[key]?.trim() ? [[key, listOf(record[key])] as const] : [],
      ),
      ...LABEL_FLAGS.flatMap((key) =>
        record[key]?.trim()
          ? [[key, csvBoolean(record[key].trim())] as const]
          : [],
      ),
    ]),
    ...(name && { name }),
    ...(shelfLifeDays !== undefined && {
      shelfLifeDays: csvInteger(shelfLifeDays),
    }),
    ...(openedShelfLifeDays !== undefined && {
      openedShelfLifeDays: csvInteger(openedShelfLifeDays),
    }),
    ...(unlimitedStock && { unlimitedStock: csvBoolean(unlimitedStock) }),
  };
};

const supplierNameOf = (record: CsvRecord | undefined) =>
  record?.supplier?.trim() || null;

const recipeNameOf = (record: CsvRecord | undefined) =>
  record?.recipe?.trim() || null;

const animalOriginsOf = ({ beefOrigins, porkOrigins }: IngredientImportDto) =>
  porkOrigins || beefOrigins
    ? {
        ...(porkOrigins && { pork: porkOrigins }),
        ...(beefOrigins && { beef: beefOrigins }),
      }
    : null;

@Injectable()
export class IngredientImportService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ingredientPriceHistoryService: IngredientPriceHistoryService,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
  ) {}

  template(): string {
    return toCsv([
      INGREDIENT_IMPORT_COLUMNS,
      [
        '抹茶粉',
        'Matcha Powder',
        '抹茶パウダー',
        '말차 파우더',
        '抹茶粉',
        '森半宇治抹茶粉 PCT-2 茗（無糖）',
        '全國食材廣場',
        '',
        'GRM',
        '950.00',
        '100',
        'GRM',
        '100',
        365,
        30,
        'false',
        '500',
        '公克',
        'https://www.cross-country.com.tw',
        '開封後冷藏',
        '',
        '',
        '',
        'false',
        'false',
        'false',
        'false',
        'false',
        'false',
      ],
      [
        '抹茶奶酪',
        'Matcha Panna Cotta',
        '抹茶パンナコッタ',
        '말차 판나코타',
        '抹茶奶酪',
        '',
        '',
        '抹茶奶酪',
        'GRM',
        '',
        '',
        '',
        '300',
        '',
        '',
        'false',
        '',
        '公克',
        '',
        '自製',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ],
    ]);
  }

  async import(
    organizationId: string,
    file: Buffer,
    options: {
      dryRun?: boolean;
      canCreate: boolean;
      canUpdate: boolean;
      actor: ImportActor;
    },
  ): Promise<ImportResultDto> {
    const [ingredients, suppliers, recipes, recipeLines] = await Promise.all([
      this.db
        .select()
        .from(ingredient)
        .where(eq(ingredient.organizationId, organizationId)),
      this.db
        .select({ id: supplier.id, name: supplier.name })
        .from(supplier)
        .where(eq(supplier.organizationId, organizationId)),
      this.db
        .select()
        .from(recipe)
        .where(eq(recipe.organizationId, organizationId)),
      this.db
        .select({
          ingredientId: recipeIngredient.ingredientId,
          recipeId: recipeIngredient.recipeId,
        })
        .from(recipeIngredient)
        .innerJoin(recipe, eq(recipe.id, recipeIngredient.recipeId))
        .where(eq(recipe.organizationId, organizationId)),
    ]);
    const suppliersNamed = (name: string) =>
      suppliers.filter((found) => found.name.trim() === name);
    const recipesNamed = (name: string | null) =>
      name
        ? recipes.filter((found) => found.name['zh-TW']?.trim() === name)
        : [];
    const ingredientsOf = (record: CsvRecord | undefined) =>
      ingredients.filter(
        ({ name }) =>
          name['zh-TW']?.trim() === record?.[MATCHED_NAME_COLUMN]?.trim(),
      );

    const rows = await validateCsvRows(file, IngredientImportDto, (record) =>
      toPlain(
        record,
        Boolean(recipeNameOf(record)) ||
          ingredientsOf(record).some(({ recipeId }) => recipeId),
      ),
    );

    const linked = rows.flatMap(({ record }) =>
      recipesNamed(recipeNameOf(record))
        .slice(0, 1)
        .map(({ id }) => ({
          ingredientId: ingredientsOf(record)[0]?.id,
          recipeId: id,
        })),
    );
    const linkedIds = new Set(linked.map(({ ingredientId }) => ingredientId));
    const kept = ingredients.filter(
      ({ id, recipeId }) => recipeId && !linkedIds.has(id),
    );
    const sourcedIds = new Set([...linkedIds, ...kept.map(({ id }) => id)]);
    const sourceRecipeIds = new Set(
      [...linked, ...kept].map(({ recipeId }) => recipeId),
    );
    const isNested = (recipeId: string, ingredientId: string | undefined) =>
      recipeLines.some(
        (line) =>
          (line.recipeId === recipeId && sourcedIds.has(line.ingredientId)) ||
          (line.ingredientId === ingredientId &&
            sourceRecipeIds.has(line.recipeId)),
      );

    const planned = planImportRows(
      rows,
      ingredients,
      {
        column: MATCHED_NAME_COLUMN,
        data: ({ name }) => name['zh-TW'] ?? '',
        existing: ({ name }) => name['zh-TW']?.trim() ?? '',
      },
      {
        ...options,
        rowErrors: ({ record, data }, existing) => {
          const supplierName = supplierNameOf(record);
          const supplierMatches = supplierName
            ? suppliersNamed(supplierName).length
            : 1;
          const recipeName = recipeNameOf(record);
          const [source, ...sameNamed] = recipesNamed(recipeName);
          const sourceErrorCode =
            source &&
            (sourceRecipeErrorCode(source, data.unitCode) ??
              (isNested(source.id, existing?.id)
                ? 'sourceRecipeNested'
                : null));
          const { eligibleQuantityUnitCode, inventoryLevel, unitCode } = data;

          return [
            ...(recipeName && (!source || sameNamed.length)
              ? [
                  importRowError(
                    source ? 'importNameAmbiguous' : 'importRecipeNotFound',
                    'recipe',
                  ),
                ]
              : sourceErrorCode
                ? [inventoryRowError(sourceErrorCode, 'recipe')]
                : []),
            ...(recipeName &&
            existing &&
            !existing.recipeId &&
            sourcedIngredientFieldErrors(existing).length
              ? [importRowError('importIngredientPurchased', 'recipe')]
              : []),
            ...(data.sourced
              ? sourcedIngredientFieldErrors({
                  ...data,
                  animalOrigins: animalOriginsOf(data),
                  supplierId: supplierName,
                }).map(({ code, field }) =>
                  inventoryRowError(
                    code,
                    field === 'supplierId'
                      ? 'supplier'
                      : field !== 'animalOrigins'
                        ? field
                        : data.porkOrigins
                          ? 'porkOrigins'
                          : 'beefOrigins',
                  ),
                )
              : []),
            ...(existing && inventoryLevel != null
              ? [
                  importRowError(
                    'importInventoryLevelOnUpdate',
                    'inventoryLevel',
                  ),
                ]
              : []),
            ...(existing && existing.unitCode !== unitCode
              ? [importRowError('importUnitCodeOnUpdate', 'unitCode')]
              : []),
            ...(existing?.unlimitedStock && data.unlimitedStock === false
              ? [
                  importRowError(
                    'importUnlimitedStockRecount',
                    'unlimitedStock',
                  ),
                ]
              : []),
            ...(data.sourced || supplierMatches === 1
              ? []
              : [
                  importRowError(
                    supplierMatches
                      ? 'importNameAmbiguous'
                      : 'importSupplierNotFound',
                    'supplier',
                  ),
                ]),
            ...(!data.sourced &&
            eligibleQuantityUnitCode &&
            !COMPATIBLE_UNIT_CODES[unitCode].includes(eligibleQuantityUnitCode)
              ? [
                  importRowError(
                    'importValueInvalid',
                    'eligibleQuantityUnitCode',
                  ),
                ]
              : []),
          ];
        },
      },
    );

    const replacedRecipeOf = ({
      record,
      existing,
    }: (typeof planned)[number]) => {
      const [source] = recipesNamed(recipeNameOf(record));
      const replaced =
        source &&
        source.id !== existing?.recipeId &&
        recipes.find(({ id }) => id === existing?.recipeId);

      return replaced && localize(replaced.name, 'zh-TW')?.trim();
    };

    const result = importResult(
      planned.map((planRow) => {
        const { row, action, errors, name } = planRow;
        const replacedRecipe = action === 'update' && replacedRecipeOf(planRow);

        return {
          row,
          action,
          errors,
          name,
          ...(replacedRecipe && { replacedRecipe }),
        };
      }),
      options.dryRun,
    );
    if (options.dryRun) return result;

    const created = planned.filter(({ data, existing }) => data && !existing);
    await this.db.transaction(async (tx) => {
      if (created.length)
        await tx
          .update(ingredient)
          .set({ sortOrder: sql`${ingredient.sortOrder} + ${created.length}` })
          .where(eq(ingredient.organizationId, organizationId));

      for (const planRow of planned) {
        const { record, data, existing } = planRow;
        if (!data) continue;
        const {
          beefOrigins,
          inventoryLevel,
          porkOrigins,
          sourced: _,
          ...fields
        } = data;
        const supplierName = supplierNameOf(record);
        const values = {
          ...fields,
          ...((porkOrigins || beefOrigins) && {
            animalOrigins: {
              ...existing?.animalOrigins,
              ...animalOriginsOf(data),
            },
          }),
          recipeId: recipesNamed(recipeNameOf(record))[0]?.id,
          supplierId: supplierName ? suppliersNamed(supplierName)[0].id : null,
        };

        const [row] = existing
          ? await tx
              .update(ingredient)
              .set(
                Object.fromEntries(
                  Object.entries(values).filter(([, value]) => value != null),
                ),
              )
              .where(eq(ingredient.id, existing.id))
              .returning()
          : await tx
              .insert(ingredient)
              .values({
                ...values,
                id: randomUUID(),
                organizationId,
                sortOrder: created.indexOf(planRow),
              })
              .returning();
        if (!row) throw notFoundError('ingredientNotFound');
        await this.ingredientPriceHistoryService.record(
          tx,
          row,
          options.actor.id,
        );

        const opened =
          !existing && inventoryLevel != null && Number(inventoryLevel)
            ? await this.inventoryTransactionsService.recordCount(
                row.id,
                { inventoryLevel },
                tx,
                options.actor.id,
                { openingStock: true },
              )
            : null;

        await insertImportAudit(
          tx,
          { resource: 'ingredient', id: row.id },
          organizationId,
          options.actor,
          existing && {
            ...existing,
            sortOrder: existing.sortOrder + created.length,
          },
          opened ? { ...row, inventoryLevel: opened.created.balance } : row,
        );
      }
    });

    return result;
  }
}
