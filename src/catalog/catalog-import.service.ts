import { HttpException, Inject, Injectable } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsNotEmpty,
  IsString,
  ValidateIf,
} from 'class-validator';
import { asc, eq, isNull, sql, TransactionRollbackError } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';
import type {
  ImportResultDto,
  ImportRowErrorDto,
  ImportRowResultDto,
} from '../common/dto/csv-import.dto.js';
import { AUDIT_TABLES } from '../common/utils/audit-resources.js';
import {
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
  type PlannedImportRow,
} from '../common/utils/csv-import.js';
import {
  catalogItem,
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../db/schema/catalog.js';
import type { LocalizedText } from '../db/schema/enums.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { toCsv } from '../reports/report-csv.service.js';

import { CatalogMenuEventsService } from './catalog-menu-events.service.js';
import { CatalogService } from './catalog.service.js';
import { CreateCatalogItemDto } from './dto/create-catalog-item.dto.js';
import { CreateCatalogModifierGroupDto } from './dto/create-catalog-modifier-group.dto.js';
import { CreateCatalogModifierDto } from './dto/create-catalog-modifier.dto.js';
import { CreateCatalogSectionDto } from './dto/create-catalog-section.dto.js';

export const CATALOG_IMPORT_KINDS = [
  'sections',
  'modifier-groups',
  'modifiers',
  'items',
] as const;

export type CatalogImportKind = (typeof CATALOG_IMPORT_KINDS)[number];

class CatalogSectionImportDto extends PickType(CreateCatalogSectionDto, [
  'name',
  'description',
]) {}

class CatalogModifierImportDto extends PickType(CreateCatalogModifierDto, [
  'displayName',
  'priceAdjustment',
  'cupSize',
  'cupSeal',
  'spiceLevel',
  'servingTemperatures',
]) {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  group: string;
}

class CatalogItemImportDto extends PickType(CreateCatalogItemDto, [
  'name',
  'description',
  'servingTemperatures',
  'recommendedServingTemperatureLevel',
  'sweetness',
  'fixedSweetnessLevel',
  'recommendedSweetnessLevel',
  'suggestedPrice',
]) {
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  section?: string;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  modifierGroups?: string[];
}

const TEXT_PREFIXES = ['name', 'description', 'displayName'].map(
  (field) => `${field}.`,
);
const INTEGER_COLUMNS = new Set(['minSelectionCount', 'maxSelectionCount']);

const LIST_SEPARATORS: Record<string, RegExp> = {
  modifierGroups: /\r?\n/,
  servingTemperatures: /[\s,、;；]+/,
};

const cellValue = (column: string, cell: string) => {
  const value = cell.trim();
  if (!value) return undefined;
  if (INTEGER_COLUMNS.has(column)) return csvInteger(value);
  const separator = LIST_SEPARATORS[column];

  return separator
    ? value
        .split(separator)
        .map((entry) => entry.trim())
        .filter(Boolean)
    : value;
};

const toPlain = (record: CsvRecord) => ({
  ...Object.fromEntries(
    Object.entries(record)
      .filter(
        ([column]) =>
          !TEXT_PREFIXES.some((prefix) => column.startsWith(prefix)),
      )
      .map(([column, cell]) => [column, cellValue(column, cell)]),
  ),
  ...Object.fromEntries(
    TEXT_PREFIXES.flatMap((prefix) => {
      const text = csvLocalizedText(record, prefix);

      return text && Object.keys(text).length
        ? [[prefix.slice(0, -1), text]]
        : [];
    }),
  ),
});

const zhName = (text: LocalizedText | null) => text?.['zh-TW']?.trim() ?? '';

const modifierKey = (group: string, name: string) => `${group}=${name}`;

const TEMPLATES: Record<CatalogImportKind, string[][]> = {
  sections: [
    [...csvLocalizedColumns('name.'), ...csvLocalizedColumns('description.')],
    ['咖啡', 'Coffee', 'コーヒー', '커피', '咖啡', '', '', '', '', ''],
  ],
  'modifier-groups': [
    [
      ...csvLocalizedColumns('displayName.'),
      'minSelectionCount',
      'maxSelectionCount',
    ],
    ['加料', 'Add-ons', 'トッピング', '토핑', '加料', '0', '3'],
  ],
  modifiers: [
    [
      'group',
      ...csvLocalizedColumns('displayName.'),
      'priceAdjustment',
      'cupSize',
      'cupSeal',
      'spiceLevel',
      'servingTemperatures',
    ],
    [
      '加料',
      '奶蓋',
      'Milk Foam',
      'ミルクフォーム',
      '밀크폼',
      '奶盖',
      '30',
      '',
      '',
      '',
      'Iced',
    ],
  ],
  items: [
    [
      'section',
      ...csvLocalizedColumns('name.'),
      ...csvLocalizedColumns('description.'),
      'suggestedPrice',
      'servingTemperatures',
      'recommendedServingTemperatureLevel',
      'sweetness',
      'fixedSweetnessLevel',
      'recommendedSweetnessLevel',
      'modifierGroups',
    ],
    [
      '咖啡',
      '拿鐵',
      'Latte',
      'カフェラテ',
      '카페 라테',
      '拿铁',
      '濃縮咖啡加鮮奶',
      'Espresso with fresh milk',
      'エスプレッソと牛乳',
      '에스프레소와 우유',
      '浓缩咖啡加鲜奶',
      '120',
      'Iced、Hot',
      'RegularIce',
      'NotApplicable',
      '',
      '',
      '加料',
    ],
  ],
};

type CatalogImportOptions = { dryRun?: boolean; actor: ImportActor };

type CatalogResource =
  'catalogSection' | 'catalogModifierGroup' | 'catalogModifier' | 'catalogItem';

type WrittenRow = {
  id: string;
  menuTargetId?: string;
  removedModifierGroups?: string[];
};

type ImportPlan<T> = {
  planned: PlannedImportRow<T, { id: string }>[];
  write: (data: T, existing: { id: string } | undefined) => Promise<WrittenRow>;
};

const rowErrorOf = (error: unknown): ImportRowErrorDto => {
  if (!(error instanceof HttpException)) throw error;
  const { code, message } = error.getResponse() as ImportRowErrorDto;

  return { code, message };
};

const auditedRow = async (
  tx: Transaction,
  resource: CatalogResource,
  id: string | undefined,
) => {
  if (!id) return undefined;
  const table = AUDIT_TABLES[resource];
  const [row] = await tx.select().from(table).where(eq(table.id, id));

  return row;
};

const linkedGroups = (tx: Transaction, catalogItemId: string) =>
  tx
    .select()
    .from(catalogItemModifierGroup)
    .where(eq(catalogItemModifierGroup.catalogItemId, catalogItemId))
    .orderBy(asc(catalogItemModifierGroup.sortOrder));

const brandSections = (tx: Transaction) =>
  tx
    .select({ id: catalogSection.id, name: catalogSection.name })
    .from(catalogSection)
    .where(isNull(catalogSection.ownerOrganizationId));

const brandGroups = (tx: Transaction) =>
  tx
    .select({
      id: catalogModifierGroup.id,
      displayName: catalogModifierGroup.displayName,
    })
    .from(catalogModifierGroup)
    .where(isNull(catalogModifierGroup.ownerOrganizationId));

const groupErrors = (
  column: string,
  groups: { displayName: LocalizedText }[],
  names: string[],
) =>
  names.flatMap((line) => {
    const { length } = groups.filter(
      ({ displayName }) => zhName(displayName) === line,
    );

    return length === 1
      ? []
      : [
          importRowError(
            length
              ? 'importModifierGroupAmbiguous'
              : 'importModifierGroupNotFound',
            column,
            { line },
          ),
        ];
  });

@Injectable()
export class CatalogImportService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly catalogService: CatalogService,
    private readonly catalogMenuEvents: CatalogMenuEventsService,
  ) {}

  template(kind: CatalogImportKind): string {
    return toCsv(TEMPLATES[kind]);
  }

  import(
    kind: CatalogImportKind,
    file: Buffer,
    options: CatalogImportOptions,
  ): Promise<ImportResultDto> {
    switch (kind) {
      case 'sections':
        return this.importSections(file, options);
      case 'modifier-groups':
        return this.importModifierGroups(file, options);
      case 'modifiers':
        return this.importModifiers(file, options);
      case 'items':
        return this.importItems(file, options);
    }
  }

  private async importSections(file: Buffer, options: CatalogImportOptions) {
    const rows = await validateCsvRows(file, CatalogSectionImportDto, toPlain);

    return this.apply<CatalogSectionImportDto>(
      'catalogSection',
      'sectionIds',
      options,
      async (tx, catalog) => ({
        planned: planImportRows(
          rows,
          await brandSections(tx),
          {
            column: 'name.zh-TW',
            data: ({ name }) => zhName(name),
            existing: ({ name }) => zhName(name),
          },
          { canCreate: true, canUpdate: true },
        ),
        write: (data, existing) =>
          existing
            ? catalog.updateSection(existing.id, data)
            : catalog.createSection(data),
      }),
    );
  }

  private async importModifierGroups(
    file: Buffer,
    options: CatalogImportOptions,
  ) {
    const rows = await validateCsvRows(
      file,
      CreateCatalogModifierGroupDto,
      toPlain,
    );

    return this.apply<CreateCatalogModifierGroupDto>(
      'catalogModifierGroup',
      'modifierGroupIds',
      options,
      async (tx, catalog) => ({
        planned: planImportRows(
          rows,
          await brandGroups(tx),
          {
            column: 'displayName.zh-TW',
            data: ({ displayName }) => zhName(displayName),
            existing: ({ displayName }) => zhName(displayName),
          },
          { canCreate: true, canUpdate: true },
        ),
        write: (data, existing) =>
          existing
            ? catalog.updateModifierGroup(existing.id, data)
            : catalog.createModifierGroup(data),
      }),
    );
  }

  private async importModifiers(file: Buffer, options: CatalogImportOptions) {
    const rows = await validateCsvRows(file, CatalogModifierImportDto, toPlain);

    return this.apply<CatalogModifierImportDto>(
      'catalogModifier',
      'modifierGroupIds',
      options,
      async (tx, catalog) => {
        const groups = await brandGroups(tx);

        return {
          planned: planImportRows(
            rows,
            await tx
              .select({
                id: catalogModifier.id,
                displayName: catalogModifier.displayName,
                groupName: catalogModifierGroup.displayName,
              })
              .from(catalogModifier)
              .innerJoin(
                catalogModifierGroup,
                eq(
                  catalogModifierGroup.id,
                  catalogModifier.catalogModifierGroupId,
                ),
              )
              .where(isNull(catalogModifierGroup.ownerOrganizationId)),
            {
              column: 'displayName.zh-TW',
              data: ({ group, displayName }) =>
                modifierKey(group, zhName(displayName)),
              existing: ({ groupName, displayName }) =>
                modifierKey(zhName(groupName), zhName(displayName)),
            },
            {
              canCreate: true,
              canUpdate: true,
              rowErrors: ({ data }) =>
                groupErrors('group', groups, [data.group]),
            },
          ).map((row) => ({
            ...row,
            name:
              row.name && row.record?.group?.trim()
                ? modifierKey(row.record.group.trim(), row.name)
                : row.name,
          })),
          write: async ({ group, ...data }, existing) => {
            const { id, catalogModifierGroupId: menuTargetId } = existing
              ? await catalog.updateModifier(existing.id, data)
              : await catalog.createModifier(
                  groups.find(
                    ({ displayName }) => zhName(displayName) === group,
                  )?.id ?? '',
                  data,
                );

            return { id, menuTargetId };
          },
        };
      },
    );
  }

  private async importItems(file: Buffer, options: CatalogImportOptions) {
    const rows = await validateCsvRows(file, CatalogItemImportDto, toPlain);

    return this.apply<CatalogItemImportDto>(
      'catalogItem',
      'itemIds',
      options,
      async (tx, catalog) => {
        const items = await tx
          .select({ id: catalogItem.id, name: catalogItem.name })
          .from(catalogItem)
          .where(isNull(catalogItem.ownerOrganizationId));
        const sections = await brandSections(tx);
        const groups = await brandGroups(tx);
        const sectionsNamed = (section: string | undefined) =>
          sections.filter(({ name }) => zhName(name) === section);

        return {
          planned: planImportRows(
            rows,
            items,
            {
              column: 'name.zh-TW',
              data: ({ name }) => zhName(name),
              existing: ({ name }) => zhName(name),
            },
            {
              canCreate: true,
              canUpdate: true,
              rowErrors: ({ data: { section, modifierGroups } }, existing) => {
                const { length } = sectionsNamed(section);

                return [
                  ...(length === 1 || (existing && !section)
                    ? []
                    : [
                        importRowError(
                          !section
                            ? 'importValueRequired'
                            : length
                              ? 'importNameAmbiguous'
                              : 'importCatalogSectionNotFound',
                          'section',
                          { columns: 'section' },
                        ),
                      ]),
                  ...groupErrors(
                    'modifierGroups',
                    groups,
                    modifierGroups ?? [],
                  ),
                ];
              },
            },
          ),
          write: async ({ section, modifierGroups, ...data }, existing) => {
            const [found] = sectionsNamed(section);
            const values = {
              ...data,
              modifierGroupIds: modifierGroups?.flatMap((line) =>
                groups
                  .filter(({ displayName }) => zhName(displayName) === line)
                  .map(({ id }) => id),
              ),
            };
            const before = existing ? await linkedGroups(tx, existing.id) : [];
            if (existing) await startDeletedRecordBatch(tx);
            const { id } = existing
              ? await catalog.updateItem(existing.id, {
                  ...values,
                  catalogSectionId: found?.id,
                })
              : await catalog.createItem(found?.id ?? '', values);
            const after = await linkedGroups(tx, id);

            for (const linkId of new Set(
              [...before, ...after].map((link) => link.id),
            ))
              await insertImportAudit(
                tx,
                {
                  resource: 'catalogItem',
                  id,
                  via: 'catalogItemModifierGroup',
                },
                null,
                options.actor,
                before.find((link) => link.id === linkId),
                after.find((link) => link.id === linkId),
              );

            const removed = before.filter(
              (link) => !after.some(({ id: kept }) => kept === link.id),
            );

            return {
              id,
              removedModifierGroups: removed.map(({ catalogModifierGroupId }) =>
                zhName(
                  groups.find(
                    ({ id: group }) => group === catalogModifierGroupId,
                  )?.displayName ?? null,
                ),
              ),
            };
          },
        };
      },
    );
  }

  // 預覽和寫入走同一段程式：實際寫一次，預覽或有錯時整批還原
  private async apply<T>(
    resource: CatalogResource,
    menuTarget: 'itemIds' | 'modifierGroupIds' | 'sectionIds',
    { dryRun, actor }: CatalogImportOptions,
    plan: (tx: Transaction, catalog: CatalogService) => Promise<ImportPlan<T>>,
  ): Promise<ImportResultDto> {
    const rows: ImportRowResultDto[] = [];
    const menuTargetIds = new Set<string>();

    await this.db
      .transaction(async (tx) => {
        // 名稱沒有唯一限制，兩份檔案同時匯入時各自都看不到對方未提交的新增
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended('catalog_import', 0))`,
        );
        const { planned, write } = await plan(
          tx,
          this.catalogService.within(tx),
        );

        // 新增的資料會排在最前面，倒著寫入才會維持檔案的順序
        for (const {
          row,
          action,
          errors,
          name,
          data,
          existing,
        } of planned.toReversed()) {
          const result: ImportRowResultDto = { row, action, errors, name };
          rows.unshift(result);
          if (!data || action === 'error') continue;

          try {
            const before = await auditedRow(tx, resource, existing?.id);
            const { id, menuTargetId, removedModifierGroups } = await write(
              data,
              existing,
            );
            await insertImportAudit(
              tx,
              { resource, id },
              null,
              actor,
              before,
              await auditedRow(tx, resource, id),
            );
            menuTargetIds.add(menuTargetId ?? id);
            if (removedModifierGroups?.length)
              result.removedModifierGroups = removedModifierGroups;
          } catch (error) {
            result.errors = [rowErrorOf(error)];
            result.action = 'error';
          }
        }

        if (dryRun || rows.some(({ errors }) => errors.length)) tx.rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof TransactionRollbackError)) throw error;
      });

    const result = importResult(rows, dryRun);
    if (!dryRun)
      await this.catalogMenuEvents.push({ [menuTarget]: [...menuTargetIds] });

    return result;
  }
}
