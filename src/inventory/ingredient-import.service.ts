import { Inject, Injectable } from '@nestjs/common';
import { PickType } from '@nestjs/swagger';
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
import { ingredient, supplier } from '../db/schema/inventory.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { toCsv } from '../reports/report-csv.service.js';

import {
  CreateIngredientDto,
  IsCountryCodes,
} from './dto/create-ingredient.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { notFoundError } from './inventory-errors.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';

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
}

const NAME_PREFIX = 'name.';

const MATCHED_NAME_COLUMN = `${NAME_PREFIX}zh-TW`;

export const INGREDIENT_IMPORT_COLUMNS = [
  ...csvLocalizedColumns(NAME_PREFIX),
  'brand',
  'supplier',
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

const toPlain = (csvRecord: CsvRecord) => {
  const {
    supplier: _,
    shelfLifeDays,
    openedShelfLifeDays,
    unlimitedStock,
    ...record
  } = csvRecord;
  const name = csvLocalizedText(record, NAME_PREFIX);

  return {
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
    const [rows, ingredients, suppliers] = await Promise.all([
      validateCsvRows(file, IngredientImportDto, toPlain),
      this.db
        .select()
        .from(ingredient)
        .where(eq(ingredient.organizationId, organizationId)),
      this.db
        .select({ id: supplier.id, name: supplier.name })
        .from(supplier)
        .where(eq(supplier.organizationId, organizationId)),
    ]);
    const suppliersNamed = (name: string) =>
      suppliers.filter((found) => found.name.trim() === name);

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
          const { eligibleQuantityUnitCode, inventoryLevel, unitCode } = data;

          return [
            ...(existing?.recipeId
              ? [importRowError('importIngredientSourced', MATCHED_NAME_COLUMN)]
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
            ...(supplierMatches === 1
              ? []
              : [
                  importRowError(
                    supplierMatches
                      ? 'importNameAmbiguous'
                      : 'importSupplierNotFound',
                    'supplier',
                  ),
                ]),
            ...(eligibleQuantityUnitCode &&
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

    const result = importResult(
      planned.map(({ row, action, errors, name }) => ({
        row,
        action,
        errors,
        name,
      })),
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
        const { beefOrigins, inventoryLevel, porkOrigins, ...fields } = data;
        const supplierName = supplierNameOf(record);
        const values = {
          ...fields,
          ...((porkOrigins || beefOrigins) && {
            animalOrigins: {
              ...existing?.animalOrigins,
              ...(porkOrigins && { pork: porkOrigins }),
              ...(beefOrigins && { beef: beefOrigins }),
            },
          }),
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
