import { Inject, Injectable } from '@nestjs/common';
import { PickType } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { randomUUID } from 'crypto';
import { and, asc, eq, getTableColumns } from 'drizzle-orm';

import type {
  ImportResultDto,
  ImportRowErrorDto,
} from '../common/dto/csv-import.dto.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import {
  CSV_LANGUAGES,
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
import { catalogModifier, catalogModifierGroup } from '../db/schema/catalog.js';
import type { LocalizedText } from '../db/schema/enums.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
  type RecipeIngredient,
} from '../db/schema/inventory.js';
import { menu, modifier } from '../db/schema/menus.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { ownedByStore } from '../menus/store-catalog-reads.js';
import { toCsv } from '../reports/report-csv.service.js';

import {
  CreateRecipeDto,
  CreateRecipeIngredientDto,
} from './dto/create-recipe.dto.js';
import {
  inventoryErrorMessage,
  notFoundError,
  type InventoryErrorCode,
} from './inventory-errors.js';
import { bindMenuItemByRecipeName } from './recipe-menu-item-binding.js';
import {
  isRecipeYieldUnpaired,
  sourceRecipeUpdateErrorCode,
} from './recipe-rules.js';
import {
  rethrowBindingConflict,
  storeModifierIdOf,
} from './recipes.service.js';

class RecipeImportDto extends PickType(CreateRecipeDto, [
  'name',
  'recipeYield',
  'recipeYieldQuantity',
  'recipeYieldUnitCode',
  'shelfLifeDays',
] as const) {}

class MaterialQuantityDto extends PickType(CreateRecipeIngredientDto, [
  'requiredQuantity',
] as const) {}

type Material = { ingredientId: string; requiredQuantity: string };

type StoreModifierOption = {
  catalogModifierId: string;
  groupName: LocalizedText;
  name: LocalizedText;
  recipeId: string | null;
};

const NAME_PREFIX = 'name.';

const MATCHED_NAME_COLUMN = `${NAME_PREFIX}zh-TW`;

const INSTRUCTIONS_PREFIX = 'recipeInstructions.';

const INSTRUCTION_COLUMNS = csvLocalizedColumns(INSTRUCTIONS_PREFIX);

export const RECIPE_IMPORT_COLUMNS = [
  ...csvLocalizedColumns(NAME_PREFIX),
  'recipeYield',
  'recipeYieldQuantity',
  'recipeYieldUnitCode',
  'shelfLifeDays',
  'modifier',
  'ingredients',
  ...INSTRUCTION_COLUMNS,
];

const toPlain = (csvRecord: CsvRecord) => {
  const {
    ingredients: _,
    modifier: __,
    recipeYield,
    shelfLifeDays,
    ...record
  } = csvRecord;
  const name = csvLocalizedText(record, NAME_PREFIX);

  return {
    ...Object.fromEntries(
      Object.entries(record)
        .filter(
          ([key]) =>
            !key.startsWith(NAME_PREFIX) && !INSTRUCTION_COLUMNS.includes(key),
        )
        .map(([key, value]) => [key, value || null]),
    ),
    name: name?.['zh-TW'] ? name : {},
    ...(recipeYield && { recipeYield: csvInteger(recipeYield) }),
    ...(shelfLifeDays !== undefined && {
      shelfLifeDays: csvInteger(shelfLifeDays),
    }),
  };
};

const linesOf = (cell: string | undefined) =>
  (cell ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const recipeRowError = (
  code: InventoryErrorCode,
  column: string,
): ImportRowErrorDto => ({
  column,
  code,
  message: inventoryErrorMessage(code),
});

const parseMaterials = (
  record: CsvRecord | undefined,
  ingredients: { id: string; name: LocalizedText }[],
) => {
  const materials: Material[] = [];
  const errors: ImportRowErrorDto[] = [];

  for (const line of linesOf(record?.ingredients)) {
    const separator = line.lastIndexOf('=');
    const name = line.slice(0, Math.max(separator, 0)).trim();
    const requiredQuantity = line.slice(separator + 1).trim();
    const matches = ingredients.filter(
      (found) => found.name['zh-TW']?.trim() === name,
    );
    const code =
      !name ||
      validateSync(plainToInstance(MaterialQuantityDto, { requiredQuantity }))
        .length
        ? 'importIngredientLineInvalid'
        : !matches.length
          ? 'importIngredientNotFound'
          : matches.length > 1
            ? 'importIngredientAmbiguous'
            : materials.some(
                  ({ ingredientId }) => ingredientId === matches[0].id,
                )
              ? 'importIngredientDuplicated'
              : null;

    if (code) errors.push(importRowError(code, 'ingredients', { line }));
    else materials.push({ ingredientId: matches[0].id, requiredQuantity });
  }

  return { materials, errors };
};

const compactModifierLine = (line: string) =>
  line.replace(/\s*=\s*/g, '=').trim();

const modifierLineOf = ({ groupName, name }: StoreModifierOption) =>
  compactModifierLine(`${groupName['zh-TW']}=${name['zh-TW']}`);

const matchModifier = (
  record: CsvRecord | undefined,
  options: StoreModifierOption[],
) => {
  const line = record?.modifier?.trim();
  if (!line) return { option: undefined, errors: [] };

  const matches = options.filter(
    (option) => modifierLineOf(option) === compactModifierLine(line),
  );

  return matches.length === 1
    ? { option: matches[0], errors: [] }
    : {
        option: undefined,
        errors: [
          importRowError(
            matches.length
              ? 'importModifierAmbiguous'
              : 'importModifierNotFound',
            'modifier',
            { line },
          ),
        ],
      };
};

const mergeInstructions = (
  record: CsvRecord | undefined,
  existing: LocalizedText[],
) => {
  const lines = CSV_LANGUAGES.map((language) => ({
    language,
    steps: linesOf(record?.[`${INSTRUCTIONS_PREFIX}${language}`]),
  }));
  const filled = lines.filter(({ steps }) => steps.length);
  const count =
    lines.find(({ language }) => language === 'zh-TW')?.steps.length ||
    existing.length;

  return {
    recipeInstructions: filled.length
      ? Array.from({ length: count }, (_, index): LocalizedText => ({
          ...existing[index],
          ...Object.fromEntries(
            filled.map(({ language, steps }) => [language, steps[index]]),
          ),
        }))
      : undefined,
    // 留白的語言沿用既有譯文，步驟數變了就對不到行，不能默默丟掉
    errors: lines
      .filter(({ language, steps }) =>
        steps.length
          ? steps.length !== count
          : count !== existing.length &&
            existing.some((step) => step[language]?.trim()),
      )
      .map(({ language }) =>
        importRowError(
          'importInstructionCountMismatch',
          `${INSTRUCTIONS_PREFIX}${language}`,
        ),
      ),
  };
};

const planMaterials = (current: RecipeIngredient[], materials: Material[]) => {
  if (!materials.length) return { removed: [], saved: [] };

  const wanted = new Set(materials.map(({ ingredientId }) => ingredientId));
  const kept = current.filter(({ ingredientId }) => wanted.has(ingredientId));
  const inOrder = kept.every(
    ({ ingredientId }, index) => materials[index].ingredientId === ingredientId,
  );
  const nextSortOrder = (current.at(-1)?.sortOrder ?? -1) + 1;

  return {
    removed: current.filter(({ ingredientId }) => !wanted.has(ingredientId)),
    saved: materials
      .map((material, index) => {
        const before = kept.find(
          ({ ingredientId }) => ingredientId === material.ingredientId,
        );

        return {
          before,
          values: {
            ...material,
            sortOrder: !inOrder
              ? index
              : (before?.sortOrder ?? nextSortOrder + index - kept.length),
          },
        };
      })
      .filter(
        ({ before, values }) =>
          before?.sortOrder !== values.sortOrder ||
          Number(before.requiredQuantity) !== Number(values.requiredQuantity),
      ),
  };
};

@Injectable()
export class RecipeImportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  template(): string {
    return toCsv([
      RECIPE_IMPORT_COLUMNS,
      [
        '抹茶奶酪',
        'Matcha Panna Cotta',
        '抹茶パンナコッタ',
        '말차 판나코타',
        '抹茶奶酪',
        4,
        '600',
        'GRM',
        3,
        '',
        '全脂牛奶=500\n抹茶粉=12.5',
        '牛奶加熱到 60°C。\n加入抹茶粉拌勻，冷藏 4 小時。',
        'Heat the milk to 60°C.\nWhisk in the matcha and chill for 4 hours.',
        '牛乳を60°Cまで温める。\n抹茶を加えて混ぜ、4時間冷蔵する。',
        '우유를 60°C까지 데운다.\n말차를 넣고 섞어 4시간 냉장한다.',
        '牛奶加热到 60°C。\n加入抹茶粉拌匀，冷藏 4 小时。',
      ],
      [
        '加濃縮',
        'Extra Shot',
        'エスプレッソ追加',
        '샷 추가',
        '加浓缩',
        1,
        '',
        '',
        '',
        '加料=濃縮',
        '咖啡豆=9',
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
      canDelete: boolean;
      actor: ImportActor;
    },
  ): Promise<ImportResultDto> {
    const [rows, recipes, ingredients, recipeIngredients, modifierOptions] =
      await Promise.all([
        validateCsvRows(file, RecipeImportDto, toPlain),
        this.db
          .select()
          .from(recipe)
          .where(eq(recipe.organizationId, organizationId)),
        this.db
          .select({
            id: ingredient.id,
            name: ingredient.name,
            recipeId: ingredient.recipeId,
            unitCode: ingredient.unitCode,
          })
          .from(ingredient)
          .where(eq(ingredient.organizationId, organizationId)),
        this.db
          .select(getTableColumns(recipeIngredient))
          .from(recipeIngredient)
          .innerJoin(recipe, eq(recipe.id, recipeIngredient.recipeId))
          .where(eq(recipe.organizationId, organizationId))
          .orderBy(
            asc(recipeIngredient.sortOrder),
            asc(recipeIngredient.createdAt),
            asc(recipeIngredient.id),
          ),
        this.db
          .select({
            catalogModifierId: catalogModifier.id,
            groupName: catalogModifierGroup.displayName,
            name: catalogModifier.displayName,
            recipeId: recipe.id,
          })
          .from(catalogModifier)
          .innerJoin(
            catalogModifierGroup,
            eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
          )
          .innerJoin(menu, eq(menu.organizationId, organizationId))
          .leftJoin(
            modifier,
            and(
              eq(modifier.menuId, menu.id),
              eq(modifier.catalogModifierId, catalogModifier.id),
            ),
          )
          .leftJoin(recipe, eq(recipe.modifierId, modifier.id))
          .where(
            ownedByStore(
              catalogModifierGroup.ownerOrganizationId,
              organizationId,
            ),
          ),
      ]);
    const sourcedIds = new Set(
      ingredients.filter(({ recipeId }) => recipeId).map(({ id }) => id),
    );

    const claimedModifierIds = new Set<string>();

    const planned = planImportRows(
      rows,
      recipes,
      {
        column: MATCHED_NAME_COLUMN,
        data: ({ name }) => name['zh-TW'] ?? '',
        existing: ({ name }) => name['zh-TW']?.trim() ?? '',
      },
      {
        ...options,
        rowErrors: ({ record, data }, existing) => {
          const { materials, errors } = parseMaterials(record, ingredients);
          const { option, errors: modifierErrors } = matchModifier(
            record,
            modifierOptions,
          );
          const duplicated =
            option && claimedModifierIds.has(option.catalogModifierId);
          if (option) claimedModifierIds.add(option.catalogModifierId);
          const sourcedUnitCodes = ingredients
            .filter(({ recipeId }) => existing && recipeId === existing.id)
            .map(({ unitCode }) => unitCode);
          const sourceErrorCode = sourceRecipeUpdateErrorCode(
            sourcedUnitCodes,
            {
              modifierId: option?.catalogModifierId,
              recipeYieldQuantity: data.recipeYieldQuantity ?? undefined,
              recipeYieldUnitCode: data.recipeYieldUnitCode ?? undefined,
            },
          );

          return [
            ...modifierErrors,
            ...(duplicated
              ? [
                  importRowError('importModifierDuplicated', 'modifier', {
                    line: record?.modifier.trim(),
                  }),
                ]
              : []),
            ...(option?.recipeId && option.recipeId !== existing?.id
              ? [recipeRowError('recipeModifierTaken', 'modifier')]
              : []),
            ...(option && existing?.menuItemId
              ? [recipeRowError('recipeMenuItemAndModifier', 'modifier')]
              : []),
            ...((option || existing?.modifierId) &&
            (data.recipeYield ?? existing?.recipeYield ?? 1) !== 1
              ? [
                  recipeRowError(
                    'modifierRecipeYieldNotOne',
                    option ? 'modifier' : 'recipeYield',
                  ),
                ]
              : []),
            ...(isRecipeYieldUnpaired(data)
              ? [
                  recipeRowError(
                    'recipeYieldUnpaired',
                    data.recipeYieldQuantity == null
                      ? 'recipeYieldQuantity'
                      : 'recipeYieldUnitCode',
                  ),
                ]
              : []),
            ...(sourceErrorCode
              ? [
                  recipeRowError(
                    sourceErrorCode,
                    sourceErrorCode === 'sourceRecipeHasModifier'
                      ? 'modifier'
                      : 'recipeYieldUnitCode',
                  ),
                ]
              : []),
            ...errors,
            ...(sourcedUnitCodes.length &&
            materials.some(({ ingredientId }) => sourcedIds.has(ingredientId))
              ? [recipeRowError('sourceRecipeNested', 'ingredients')]
              : []),
            ...mergeInstructions(record, existing?.recipeInstructions ?? [])
              .errors,
          ];
        },
      },
    ).map((row) => {
      const { option } = matchModifier(row.record, modifierOptions);
      const bound = modifierOptions.find(
        ({ recipeId }) => row.existing && recipeId === row.existing.id,
      );

      return {
        ...row,
        catalogModifierId: option?.catalogModifierId,
        replacedModifier:
          option &&
          bound &&
          option.catalogModifierId !== bound.catalogModifierId
            ? modifierLineOf(bound)
            : undefined,
        materials: planMaterials(
          recipeIngredients.filter(
            ({ recipeId }) => recipeId === row.existing?.id,
          ),
          parseMaterials(row.record, ingredients).materials,
        ),
      };
    });

    if (
      (!options.canDelete &&
        planned.some(
          ({ action, materials }) =>
            action === 'update' && materials.removed.length,
        )) ||
      (!options.canCreate &&
        planned.some(
          ({ action, materials }) =>
            action === 'update' &&
            materials.saved.some(({ before }) => !before),
        ))
    )
      throw accessForbiddenError();

    const result = importResult(
      planned.map(
        ({ row, action, errors, name, materials, replacedModifier }) => ({
          row,
          action,
          errors,
          name,
          ...(action === 'update' && replacedModifier && { replacedModifier }),
          ...(action === 'update' &&
            materials.removed.length && {
              removedIngredients: materials.removed.map(
                ({ ingredientId }) =>
                  ingredients
                    .find(({ id }) => id === ingredientId)
                    ?.name['zh-TW']?.trim() ?? '',
              ),
            }),
        }),
      ),
      options.dryRun,
    );
    if (options.dryRun) return result;

    await this.db.transaction(async (tx) => {
      for (const {
        record,
        data,
        existing,
        catalogModifierId,
        materials,
      } of planned) {
        if (!data) continue;
        const values = {
          ...data,
          name: { ...existing?.name, ...data.name },
          modifierId: await storeModifierIdOf(
            tx,
            organizationId,
            catalogModifierId,
          ),
          recipeInstructions: mergeInstructions(
            record,
            existing?.recipeInstructions ?? [],
          ).recipeInstructions,
        };

        const [row] = existing
          ? await tx
              .update(recipe)
              .set(
                Object.fromEntries(
                  Object.entries(values).filter(([, value]) => value != null),
                ),
              )
              .where(eq(recipe.id, existing.id))
              .returning()
              .catch(rethrowBindingConflict)
          : await tx
              .insert(recipe)
              .values({ ...values, id: randomUUID(), organizationId })
              .returning()
              .catch(rethrowBindingConflict);
        if (!row) throw notFoundError('recipeNotFound');

        const menuItemId =
          row.menuItemId || row.modifierId
            ? row.menuItemId
            : await bindMenuItemByRecipeName(tx, {
                name: row.name,
                organizationId,
                recipeId: row.id,
              });
        await insertImportAudit(
          tx,
          { resource: 'recipe', id: row.id },
          organizationId,
          options.actor,
          existing,
          { ...row, menuItemId },
        );

        const auditMaterial = (
          before: RecipeIngredient | undefined,
          after: RecipeIngredient | undefined,
        ) =>
          insertImportAudit(
            tx,
            { resource: 'recipe', id: row.id, via: 'recipeIngredient' },
            organizationId,
            options.actor,
            before,
            after,
          );

        for (const removed of materials.removed) {
          await startDeletedRecordBatch(tx);
          await tx
            .delete(recipeIngredient)
            .where(eq(recipeIngredient.id, removed.id));
          await auditMaterial(removed, undefined);
        }

        for (const { before, values: material } of materials.saved) {
          const [after] = before
            ? await tx
                .update(recipeIngredient)
                .set(material)
                .where(eq(recipeIngredient.id, before.id))
                .returning()
            : await tx
                .insert(recipeIngredient)
                .values({ ...material, id: randomUUID(), recipeId: row.id })
                .returning();
          if (!after) throw notFoundError('recipeIngredientNotFound');
          await auditMaterial(before, after);
        }
      }
    });

    return result;
  }
}
