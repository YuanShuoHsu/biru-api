import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { I18nContext } from 'nestjs-i18n';
import { v4 as uuidv4 } from 'uuid';

import type { Transaction } from '../attendance/attendance-audit.js';
import { DEFAULT_CUP_SIZE } from '../common/constants/serving-temperature.js';
import {
  isCheckViolation,
  isUniqueViolation,
  pgConstraint,
} from '../common/utils/pg-errors.js';
import { orderByDirection } from '../common/utils/data-grid-sort.js';
import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import { reorderSortOrders } from '../common/utils/sort-order.js';
import {
  catalogItem,
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemComboGroup,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogMedia,
  catalogModifier,
  catalogModifierGroup,
  catalogModifierRule,
  catalogModifierRuleKindEnum,
  catalogSection,
  type CatalogItem,
  type CatalogItemAddOn,
  type CatalogItemComboChoice,
  type CatalogItemComboGroup,
  type CatalogModifier,
  type CatalogModifierGroup,
  type CatalogModifierRuleKind,
  type CatalogSection,
} from '../db/schema/catalog.js';
import type { Language } from '../db/schema/enums.js';
import { recipe } from '../db/schema/inventory.js';
import {
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
} from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import { prepaidPlan } from '../db/schema/prepaid-plans.js';
import { deleteRetainingReferences } from '../deleted-records/set-null-references.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { badRequestError as imageError } from '../images/image-errors.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { MediaStorageService } from '../images/media-storage.service.js';
import {
  assertPromoDateRange,
  assertPromoWithinPrice,
  DRINK_OPTION_FIELDS,
  NEW_MENU_ITEM_DRINK_OPTIONS,
  resolveDrinkOptions,
  validateSelectionCounts,
} from '../menus/menus.service.js';
import { flatNumeric, loadComboGroups } from '../menus/store-catalog-reads.js';

import {
  badRequestError,
  conflictError,
  forbiddenError,
  notFoundError,
  type CatalogErrorCode,
} from './catalog-errors.js';
import {
  mediaQuery,
  replaceMedia,
  selectMedia,
  toMedia,
} from './catalog-media.js';
import type {
  CatalogMediaDto,
  CatalogMediaResponseDto,
} from './dto/catalog-media.dto.js';
import type {
  CatalogItemAddOnDto,
  CreateCatalogItemDto,
} from './dto/create-catalog-item.dto.js';
import type {
  CatalogItemComboChoiceDto,
  CreateCatalogItemComboGroupDto,
} from './dto/create-catalog-item-combo-group.dto.js';
import type { CreateCatalogModifierGroupDto } from './dto/create-catalog-modifier-group.dto.js';
import type { CreateCatalogModifierDto } from './dto/create-catalog-modifier.dto.js';
import type { CreateCatalogSectionDto } from './dto/create-catalog-section.dto.js';
import type { UpdateCatalogItemComboGroupDto } from './dto/update-catalog-item-combo-group.dto.js';
import type { UpdateCatalogItemDto } from './dto/update-catalog-item.dto.js';
import type { UpdateCatalogModifierGroupDto } from './dto/update-catalog-modifier-group.dto.js';
import type { UpdateCatalogModifierDto } from './dto/update-catalog-modifier.dto.js';
import type { UpdateCatalogSectionDto } from './dto/update-catalog-section.dto.js';
import { listingStillSold } from './listing-still-sold.js';

const assertItemSection = (
  section: Pick<CatalogSection, 'ownerOrganizationId'> | undefined,
  ownerOrganizationId: string | null,
) => {
  if (!section) throw notFoundError('catalogSectionNotFound');
  if (
    section.ownerOrganizationId !== null &&
    section.ownerOrganizationId !== ownerOrganizationId
  )
    throw badRequestError('catalogItemSectionOwnerMismatch');
};

const lockItemSection = async (
  tx: Transaction,
  catalogSectionId: string,
  ownerOrganizationId: string | null,
) => {
  const [section] = await tx
    .select({ ownerOrganizationId: catalogSection.ownerOrganizationId })
    .from(catalogSection)
    .where(eq(catalogSection.id, catalogSectionId))
    .for('key share');
  assertItemSection(section, ownerOrganizationId);
};

const shiftItemsDown = (tx: Transaction, catalogSectionId: string) =>
  tx
    .update(catalogItem)
    .set({ sortOrder: sql`${catalogItem.sortOrder} + 1` })
    .where(eq(catalogItem.catalogSectionId, catalogSectionId));

const assertNoReferences = (
  code: CatalogErrorCode,
  key: string,
  rows: { id: string; name: string }[],
) => {
  if (!rows.length) return;

  const lang = toLanguage(I18nContext.current()?.lang);
  throw conflictError(
    code,
    { [key]: rows },
    {
      names: new Intl.ListFormat(lang, { type: 'conjunction' }).format(
        rows.map(({ name }) => name),
      ),
    },
  );
};

type PromotionDependency = {
  kind: 'catalogSection' | 'catalogModifierGroup' | 'catalogItem';
  id: string;
  name: string;
};

const promotionDependencies =
  (kind: PromotionDependency['kind']) =>
  (rows: { id: string; name: string }[]) =>
    rows.map((row) => ({ kind, ...row }));

const assertPromotable = (dependencies: PromotionDependency[]) =>
  assertNoReferences(
    'catalogPromotionBlocked',
    'dependencies',
    dependencies.filter(
      (dependency, index) =>
        dependencies.findIndex(
          ({ kind, id }) => kind === dependency.kind && id === dependency.id,
        ) === index,
    ),
  );

const lockExclusive = async (
  tx: Transaction,
  lang: Language,
  kind: 'catalogItem' | 'catalogSection',
  targetIds: (string | null)[],
) => {
  const ids = targetIds.filter((id) => id !== null);
  if (!ids.length) return [];

  const table = { catalogItem, catalogSection }[kind];
  const rows = await tx
    .select({
      id: table.id,
      name: localizedTextSql(table.name, lang).mapWith(String),
    })
    .from(table)
    .where(and(inArray(table.id, ids), isNotNull(table.ownerOrganizationId)))
    .orderBy(asc(table.id))
    .for('key share');

  return promotionDependencies(kind)(
    rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)),
  );
};

type ItemAddOn = {
  catalogItemId: string | null;
  catalogSectionId: string | null;
  price: string | null;
};

type WithItemLinks<T> = T & {
  modifierGroupIds: string[];
  excludedModifierIds: string[];
  addOns: ItemAddOn[];
  media: CatalogMediaResponseDto[];
};

type CatalogItemListRow = WithItemLinks<CatalogItem> & {
  drinkFactsMissing: boolean;
};

const itemLinksQuery = {
  with: {
    modifierGroups: {
      columns: { catalogModifierGroupId: true },
      orderBy: [
        asc(catalogItemModifierGroup.sortOrder),
        asc(catalogItemModifierGroup.id),
      ] as SQL[],
    },
    excludedModifiers: {
      columns: { catalogModifierId: true },
      orderBy: asc(catalogItemExcludedModifier.catalogModifierId),
    },
    addOns: {
      columns: {
        addOnCatalogItemId: true,
        addOnCatalogSectionId: true,
        price: true,
      },
      orderBy: [
        asc(catalogItemAddOn.sortOrder),
        asc(catalogItemAddOn.id),
      ] as SQL[],
    },
    media: mediaQuery,
  },
} as const;

const withItemLinks = <
  T extends {
    modifierGroups: { catalogModifierGroupId: string }[];
    excludedModifiers: { catalogModifierId: string }[];
    addOns: {
      addOnCatalogItemId: string | null;
      addOnCatalogSectionId: string | null;
      price: string | null;
    }[];
    media: Parameters<typeof toMedia>[0][];
  },
>({
  modifierGroups,
  excludedModifiers,
  addOns,
  media,
  ...row
}: T): WithItemLinks<
  Omit<T, 'modifierGroups' | 'excludedModifiers' | 'addOns' | 'media'>
> => ({
  ...row,
  modifierGroupIds: modifierGroups.map(
    ({ catalogModifierGroupId }) => catalogModifierGroupId,
  ),
  excludedModifierIds: excludedModifiers.map(
    ({ catalogModifierId }) => catalogModifierId,
  ),
  addOns: addOns.map(toAddOn),
  media: media.map(toMedia),
});

const selectModifierGroupIds = async (tx: Transaction, catalogItemId: string) =>
  (
    await tx
      .select({ id: catalogItemModifierGroup.catalogModifierGroupId })
      .from(catalogItemModifierGroup)
      .where(eq(catalogItemModifierGroup.catalogItemId, catalogItemId))
      .orderBy(
        asc(catalogItemModifierGroup.sortOrder),
        asc(catalogItemModifierGroup.id),
      )
  ).map(({ id }) => id);

const replaceModifierGroups = async (
  tx: Transaction,
  { id: catalogItemId, ownerOrganizationId }: CatalogItem,
  catalogModifierGroupIds: string[] | undefined,
) => {
  if (!catalogModifierGroupIds) return;

  if (catalogModifierGroupIds.length) {
    const found = await tx
      .select({ ownerOrganizationId: catalogModifierGroup.ownerOrganizationId })
      .from(catalogModifierGroup)
      .where(inArray(catalogModifierGroup.id, catalogModifierGroupIds))
      .for('key share');
    if (found.length !== catalogModifierGroupIds.length)
      throw notFoundError('catalogModifierGroupNotFound');
    if (
      found.some(
        (group) =>
          group.ownerOrganizationId !== null &&
          group.ownerOrganizationId !== ownerOrganizationId,
      )
    )
      throw badRequestError('catalogItemModifierGroupOwnerMismatch');
  }

  await tx
    .delete(catalogItemModifierGroup)
    .where(
      and(
        eq(catalogItemModifierGroup.catalogItemId, catalogItemId),
        catalogModifierGroupIds.length
          ? notInArray(
              catalogItemModifierGroup.catalogModifierGroupId,
              catalogModifierGroupIds,
            )
          : undefined,
      ),
    );
  if (catalogModifierGroupIds.length)
    await tx
      .insert(catalogItemModifierGroup)
      .values(
        catalogModifierGroupIds.map((catalogModifierGroupId, sortOrder) => ({
          id: uuidv4(),
          catalogItemId,
          catalogModifierGroupId,
          sortOrder,
        })),
      )
      .onConflictDoUpdate({
        target: [
          catalogItemModifierGroup.catalogItemId,
          catalogItemModifierGroup.catalogModifierGroupId,
        ],
        set: { sortOrder: sql`excluded.sort_order`, updatedAt: new Date() },
        setWhere: ne(
          catalogItemModifierGroup.sortOrder,
          sql`excluded.sort_order`,
        ),
      });
};

const toAddOn = ({
  addOnCatalogItemId,
  addOnCatalogSectionId,
  price,
}: Pick<
  CatalogItemAddOn,
  'addOnCatalogItemId' | 'addOnCatalogSectionId' | 'price'
>) => ({
  catalogItemId: addOnCatalogItemId,
  catalogSectionId: addOnCatalogSectionId,
  price: flatNumeric(price),
});

const selectAddOns = (tx: Transaction, catalogItemId: string) =>
  tx
    .select({
      catalogItemId: catalogItemAddOn.addOnCatalogItemId,
      catalogSectionId: catalogItemAddOn.addOnCatalogSectionId,
      price: catalogItemAddOn.price,
    })
    .from(catalogItemAddOn)
    .where(eq(catalogItemAddOn.catalogItemId, catalogItemId))
    .orderBy(asc(catalogItemAddOn.sortOrder), asc(catalogItemAddOn.id));

const ownedByOther = (
  found: { ownerOrganizationId: string | null }[],
  ownerOrganizationId: string | null,
) =>
  found.some(
    (row) =>
      row.ownerOrganizationId !== null &&
      row.ownerOrganizationId !== ownerOrganizationId,
  );

type OptionTarget = {
  catalogItemId?: string | null;
  catalogSectionId?: string | null;
};

const optionKey = ({ catalogItemId, catalogSectionId }: OptionTarget) =>
  JSON.stringify([catalogItemId, catalogSectionId]);

const targetItemIds = (options: OptionTarget[]) =>
  options.flatMap((option) => option.catalogItemId ?? []);

// 建立套餐與把同一個品項設為選項或加購同時發生時，各自檢查都看不到對方未提交的變更；
// 依 id 順序一次鎖住之後會寫到的品項，避免互相等待而死結
const lockItems = (tx: Transaction, ids: string[], catalogSectionId?: string) =>
  tx
    .select({
      id: catalogItem.id,
      ownerOrganizationId: catalogItem.ownerOrganizationId,
    })
    .from(catalogItem)
    .where(
      or(
        inArray(catalogItem.id, ids),
        catalogSectionId
          ? eq(catalogItem.catalogSectionId, catalogSectionId)
          : undefined,
      ),
    )
    .orderBy(asc(catalogItem.id))
    .for('update');

type LockedItem = Pick<CatalogItem, 'id' | 'ownerOrganizationId'>;

type OptionKind = 'catalogItemAddOn' | 'catalogItemComboChoice';

const assertOptionTargets = async (
  tx: Transaction,
  { ownerOrganizationId }: LockedItem,
  options: OptionTarget[],
  kind: OptionKind,
  lockedItems: LockedItem[],
) => {
  const itemIds = targetItemIds(options);
  const sectionIds = options.flatMap((option) => option.catalogSectionId ?? []);
  const items = lockedItems.filter(({ id }) => itemIds.includes(id));
  const sections = sectionIds.length
    ? await tx
        .select({ ownerOrganizationId: catalogSection.ownerOrganizationId })
        .from(catalogSection)
        .where(inArray(catalogSection.id, sectionIds))
        .for('key share')
    : [];
  if (items.length !== itemIds.length || sections.length !== sectionIds.length)
    throw notFoundError(`${kind}TargetNotFound`);
  if (ownedByOther([...items, ...sections], ownerOrganizationId))
    throw badRequestError(`${kind}OwnerMismatch`);
  if (
    itemIds.length &&
    (await tx.$count(
      catalogItemComboGroup,
      inArray(catalogItemComboGroup.catalogItemId, itemIds),
    ))
  )
    throw badRequestError(`${kind}TargetIsCombo`);
};

const replaceOptions = async (
  tx: Transaction,
  item: LockedItem,
  options: OptionTarget[],
  lockedItems: LockedItem[],
  {
    kind,
    table,
    price,
    scope,
    rows,
  }: {
    kind: OptionKind;
    table: typeof catalogItemAddOn | typeof catalogItemComboChoice;
    price: Record<string, PgColumn>;
    scope: SQL;
    rows: { id: string }[];
  },
) => {
  if (
    options.some((option) => !option.catalogItemId === !option.catalogSectionId)
  )
    throw badRequestError(`${kind}TargetRequired`);
  if (options.some((option) => option.catalogItemId === item.id))
    throw badRequestError(`${kind}Self`);
  await assertOptionTargets(tx, item, options, kind, lockedItems);

  await tx.delete(table).where(
    and(
      scope,
      notInArray(
        table.id,
        rows.map(({ id }) => id),
      ),
    ),
  );
  if (!rows.length) return;

  const [[key, column]] = Object.entries(price);
  const newPrice = sql`excluded.${sql.identifier(column.name)}`;
  const newSortOrder = sql`excluded.sort_order`;
  await tx
    .insert(table as PgTable)
    .values(rows)
    .onConflictDoUpdate({
      target: table.id,
      set: {
        [key]: newPrice,
        sortOrder: newSortOrder,
        updatedAt: new Date(),
      },
      setWhere: or(
        ne(table.sortOrder, newSortOrder),
        sql`${column} IS DISTINCT FROM ${newPrice}`,
      ),
    });
};

const replaceAddOns = async (
  tx: Transaction,
  item: CatalogItem,
  addOns: CatalogItemAddOnDto[] | undefined,
  lockedItems: LockedItem[],
) => {
  if (!addOns) return;

  const scope = eq(catalogItemAddOn.catalogItemId, item.id);
  const current = new Map(
    (await tx.select().from(catalogItemAddOn).where(scope)).map((row) => [
      optionKey(toAddOn(row)),
      row,
    ]),
  );
  await replaceOptions(tx, item, addOns, lockedItems, {
    kind: 'catalogItemAddOn',
    table: catalogItemAddOn,
    price: { price: catalogItemAddOn.price },
    scope,
    rows: addOns.map((addOn, sortOrder) => {
      const saved = current.get(optionKey(addOn));

      return {
        id: saved?.id ?? uuidv4(),
        catalogItemId: item.id,
        addOnCatalogItemId: addOn.catalogItemId,
        addOnCatalogSectionId: addOn.catalogSectionId,
        price: addOn.price === undefined ? saved?.price : addOn.price,
        sortOrder,
      };
    }),
  });
};

const toComboChoice = ({
  id,
  choiceCatalogItemId,
  choiceCatalogSectionId,
  priceAdjustment,
}: CatalogItemComboChoice) => ({
  id,
  catalogItemId: choiceCatalogItemId,
  catalogSectionId: choiceCatalogSectionId,
  priceAdjustment: flatNumeric(priceAdjustment),
});

type WithComboChoices = CatalogItemComboGroup & {
  choices: ReturnType<typeof toComboChoice>[];
};

const selectComboChoices = async (
  tx: Transaction,
  catalogItemComboGroupId: string,
) =>
  (
    await tx
      .select()
      .from(catalogItemComboChoice)
      .where(
        eq(
          catalogItemComboChoice.catalogItemComboGroupId,
          catalogItemComboGroupId,
        ),
      )
      .orderBy(
        asc(catalogItemComboChoice.sortOrder),
        asc(catalogItemComboChoice.id),
      )
  ).map(toComboChoice);

const lockComboItem = async (
  tx: Transaction,
  catalogItemId: string,
  ownerOrganizationId: string | undefined,
  notFoundCode: 'catalogItemNotFound' | 'catalogItemComboGroupNotFound',
  choices: OptionTarget[] = [],
) => {
  const lockedItems = await lockItems(tx, [
    catalogItemId,
    ...targetItemIds(choices),
  ]);
  const item = lockedItems.find(({ id }) => id === catalogItemId);
  if (
    !item ||
    (ownerOrganizationId !== undefined &&
      item.ownerOrganizationId !== ownerOrganizationId)
  )
    throw notFoundError(notFoundCode);

  return { item, lockedItems };
};

const lockComboGroup = async (
  tx: Transaction,
  id: string,
  ownerOrganizationId: string | undefined,
  choices?: OptionTarget[],
) => {
  const [found] = await tx
    .select({ catalogItemId: catalogItemComboGroup.catalogItemId })
    .from(catalogItemComboGroup)
    .where(eq(catalogItemComboGroup.id, id));
  if (!found) throw notFoundError('catalogItemComboGroupNotFound');
  const locked = await lockComboItem(
    tx,
    found.catalogItemId,
    ownerOrganizationId,
    'catalogItemComboGroupNotFound',
    choices,
  );
  const [group] = await tx
    .select()
    .from(catalogItemComboGroup)
    .where(eq(catalogItemComboGroup.id, id))
    .for('update');
  if (!group) throw notFoundError('catalogItemComboGroupNotFound');

  return { ...locked, group };
};

const assertNotOffered = async (tx: Transaction, catalogItemId: string) =>
  assertNoReferences(
    'catalogItemComboReferenced',
    'catalogItems',
    await tx
      .select({
        id: catalogItem.id,
        name: localizedTextSql(
          catalogItem.name,
          toLanguage(I18nContext.current()?.lang),
        ).mapWith(String),
      })
      .from(catalogItem)
      .where(
        or(
          inArray(
            catalogItem.id,
            tx
              .select({ id: catalogItemAddOn.catalogItemId })
              .from(catalogItemAddOn)
              .where(eq(catalogItemAddOn.addOnCatalogItemId, catalogItemId)),
          ),
          inArray(
            catalogItem.id,
            tx
              .select({ id: catalogItemComboGroup.catalogItemId })
              .from(catalogItemComboGroup)
              .innerJoin(
                catalogItemComboChoice,
                eq(
                  catalogItemComboChoice.catalogItemComboGroupId,
                  catalogItemComboGroup.id,
                ),
              )
              .where(
                eq(catalogItemComboChoice.choiceCatalogItemId, catalogItemId),
              ),
          ),
        ),
      )
      .orderBy(asc(catalogItem.sortOrder), asc(catalogItem.id)),
  );

const replaceComboChoices = async (
  tx: Transaction,
  item: LockedItem,
  catalogItemComboGroupId: string,
  choices: CatalogItemComboChoiceDto[] | undefined,
  lockedItems: LockedItem[],
) => {
  if (!choices) return;

  const currentIds = new Map(
    (await selectComboChoices(tx, catalogItemComboGroupId)).map((choice) => [
      optionKey(choice),
      choice.id,
    ]),
  );
  await replaceOptions(tx, item, choices, lockedItems, {
    kind: 'catalogItemComboChoice',
    table: catalogItemComboChoice,
    price: { priceAdjustment: catalogItemComboChoice.priceAdjustment },
    scope: eq(
      catalogItemComboChoice.catalogItemComboGroupId,
      catalogItemComboGroupId,
    ),
    rows: choices.map((choice, sortOrder) => ({
      id: currentIds.get(optionKey(choice)) ?? uuidv4(),
      catalogItemComboGroupId,
      choiceCatalogItemId: choice.catalogItemId,
      choiceCatalogSectionId: choice.catalogSectionId,
      priceAdjustment: choice.priceAdjustment,
      sortOrder,
    })),
  });
};

export const assertRestoredOptions = async (
  tx: Transaction,
  catalogItemIds: string[],
  catalogItemComboGroupIds: string[],
) => {
  const items = await tx.query.catalogItem.findMany({
    columns: { id: true },
    where: or(
      inArray(catalogItem.id, catalogItemIds),
      inArray(
        catalogItem.id,
        tx
          .select({ id: catalogItemComboGroup.catalogItemId })
          .from(catalogItemComboGroup)
          .where(inArray(catalogItemComboGroup.id, catalogItemComboGroupIds)),
      ),
    ),
    with: { addOns: true, comboGroups: { with: { choices: true } } },
  });
  const parents = items.map(({ id, addOns, comboGroups }) => ({
    id,
    isCombo: comboGroups.length > 0,
    addOns: addOns.map(toAddOn),
    comboChoices: comboGroups.map(({ choices }) => choices.map(toComboChoice)),
  }));
  const locked = await lockItems(
    tx,
    parents.flatMap(({ id, addOns, comboChoices }) => [
      id,
      ...targetItemIds([...addOns, ...comboChoices.flat()]),
    ]),
  );
  for (const { id, isCombo, addOns, comboChoices } of parents) {
    const item = locked.find((row) => row.id === id);
    if (!item) continue;
    if (isCombo) await assertNotOffered(tx, id);
    await assertOptionTargets(tx, item, addOns, 'catalogItemAddOn', locked);
    for (const choices of comboChoices)
      await assertOptionTargets(
        tx,
        item,
        choices,
        'catalogItemComboChoice',
        locked,
      );
  }
};

const assertEnoughChoices = (
  choices: OptionTarget[],
  minSelectionCount: number,
) => {
  if (
    choices.length < minSelectionCount &&
    choices.every(({ catalogSectionId }) => !catalogSectionId)
  )
    throw badRequestError('catalogItemComboChoicesTooFew');
};

const assertEnoughModifiers = async (
  tx: Transaction,
  catalogModifierGroupId: string,
  minSelectionCount: number,
) => {
  if (
    (await tx.$count(
      catalogModifier,
      eq(catalogModifier.catalogModifierGroupId, catalogModifierGroupId),
    )) < minSelectionCount &&
    (await tx.$count(
      catalogItemModifierGroup,
      eq(
        catalogItemModifierGroup.catalogModifierGroupId,
        catalogModifierGroupId,
      ),
    ))
  )
    throw badRequestError('catalogModifiersTooFew');
};

const selectExcludedModifierIds = async (
  tx: Transaction,
  catalogItemId: string,
) =>
  (
    await tx
      .select({ id: catalogItemExcludedModifier.catalogModifierId })
      .from(catalogItemExcludedModifier)
      .where(eq(catalogItemExcludedModifier.catalogItemId, catalogItemId))
      .orderBy(asc(catalogItemExcludedModifier.catalogModifierId))
  ).map(({ id }) => id);

const lockModifierOwners = async (tx: Transaction, ids: string[]) => {
  const found = await tx
    .select({ ownerOrganizationId: catalogModifierGroup.ownerOrganizationId })
    .from(catalogModifier)
    .innerJoin(
      catalogModifierGroup,
      eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
    )
    .where(inArray(catalogModifier.id, ids))
    .for('key share', { of: catalogModifier });
  if (found.length !== ids.length)
    throw notFoundError('catalogModifierNotFound');

  return found;
};

const lockOwnedModifier = async (
  tx: Transaction,
  id: string,
  ownerOrganizationId?: string,
  strength: 'no key update' | 'update' = 'update',
) => {
  if (ownerOrganizationId !== undefined) {
    const [current] = await tx
      .select({ ownerOrganizationId: catalogModifierGroup.ownerOrganizationId })
      .from(catalogModifier)
      .innerJoin(
        catalogModifierGroup,
        eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
      )
      .where(eq(catalogModifier.id, id))
      .for('share', { of: catalogModifierGroup });
    if (current?.ownerOrganizationId !== ownerOrganizationId)
      throw notFoundError('catalogModifierNotFound');
  }

  const [locked] = await tx
    .select()
    .from(catalogModifier)
    .where(eq(catalogModifier.id, id))
    .for(strength);
  if (!locked) throw notFoundError('catalogModifierNotFound');

  return locked;
};

const replaceExcludedModifiers = async (
  tx: Transaction,
  { id: catalogItemId, ownerOrganizationId }: CatalogItem,
  catalogModifierIds: string[] | undefined,
) => {
  if (!catalogModifierIds) return;

  if (
    catalogModifierIds.length &&
    ownedByOther(
      await lockModifierOwners(tx, catalogModifierIds),
      ownerOrganizationId,
    )
  )
    throw badRequestError('catalogItemExcludedModifierOwnerMismatch');

  await tx
    .delete(catalogItemExcludedModifier)
    .where(
      and(
        eq(catalogItemExcludedModifier.catalogItemId, catalogItemId),
        catalogModifierIds.length
          ? notInArray(
              catalogItemExcludedModifier.catalogModifierId,
              catalogModifierIds,
            )
          : undefined,
      ),
    );
  if (catalogModifierIds.length)
    await tx
      .insert(catalogItemExcludedModifier)
      .values(
        catalogModifierIds.map((catalogModifierId) => ({
          id: uuidv4(),
          catalogItemId,
          catalogModifierId,
        })),
      )
      .onConflictDoNothing();
};

type ModifierRuleIds = {
  requiresModifierIds: string[];
  excludesModifierIds: string[];
};

type ModifierLinks = ModifierRuleIds & { media: CatalogMediaResponseDto[] };

type ModifierRuleRow = {
  otherCatalogModifierId: string;
  kind: CatalogModifierRuleKind;
};

const modifierLinksQuery = {
  with: {
    rules: {
      columns: { otherCatalogModifierId: true, kind: true },
      orderBy: asc(catalogModifierRule.otherCatalogModifierId),
    },
    media: mediaQuery,
  },
} as const;

const toModifierRuleIds = (rules: ModifierRuleRow[]): ModifierRuleIds => {
  const idsOf = (kind: CatalogModifierRuleKind) =>
    rules
      .filter((rule) => rule.kind === kind)
      .map(({ otherCatalogModifierId }) => otherCatalogModifierId);

  return {
    requiresModifierIds: idsOf('requires'),
    excludesModifierIds: idsOf('excludes'),
  };
};

const withModifierLinks = <
  T extends {
    rules: ModifierRuleRow[];
    media: Parameters<typeof toMedia>[0][];
  },
>({
  rules,
  media,
  ...row
}: T): Omit<T, 'rules' | 'media'> & ModifierLinks => ({
  ...row,
  ...toModifierRuleIds(rules),
  media: media.map(toMedia),
});

const selectModifierRuleIds = async (
  tx: Transaction,
  catalogModifierId: string,
) =>
  toModifierRuleIds(
    await tx
      .select({
        otherCatalogModifierId: catalogModifierRule.otherCatalogModifierId,
        kind: catalogModifierRule.kind,
      })
      .from(catalogModifierRule)
      .where(eq(catalogModifierRule.catalogModifierId, catalogModifierId))
      .orderBy(asc(catalogModifierRule.otherCatalogModifierId)),
  );

const selectModifierLinks = async (
  tx: Transaction,
  catalogModifierId: string,
): Promise<ModifierLinks> => ({
  ...(await selectModifierRuleIds(tx, catalogModifierId)),
  media: await selectMedia(tx, { catalogModifierId }),
});

const lockModifierRules = (tx: Transaction) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('catalog_modifier_rules', 0))`,
  );

const replaceModifierRules = async (
  tx: Transaction,
  catalogModifierId: string,
  idsOf: Partial<Record<CatalogModifierRuleKind, string[]>>,
) => {
  const kinds = catalogModifierRuleKindEnum.enumValues.filter(
    (kind) => idsOf[kind],
  );
  if (!kinds.length) return;
  const rules = kinds.flatMap((kind) =>
    (idsOf[kind] ?? []).map((otherCatalogModifierId) => ({
      kind,
      otherCatalogModifierId,
    })),
  );
  const otherIds = rules.map(
    ({ otherCatalogModifierId }) => otherCatalogModifierId,
  );
  if (
    otherIds.includes(catalogModifierId) ||
    new Set(otherIds).size !== otherIds.length
  )
    throw badRequestError('catalogModifierRuleInvalid');

  if (otherIds.length) {
    // 兩個選項同時互設規則，或群組同時升級為品牌時，各自檢查都看不到對方未提交的變更
    await lockModifierRules(tx);
    const [owner] = await tx
      .select({ ownerOrganizationId: catalogModifierGroup.ownerOrganizationId })
      .from(catalogModifier)
      .innerJoin(
        catalogModifierGroup,
        eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
      )
      .where(eq(catalogModifier.id, catalogModifierId));
    if (
      ownedByOther(
        await lockModifierOwners(tx, otherIds),
        owner?.ownerOrganizationId ?? null,
      )
    )
      throw badRequestError('catalogModifierRuleOwnerMismatch');

    const [reverse] = await tx
      .select({ id: catalogModifierRule.id })
      .from(catalogModifierRule)
      .where(
        and(
          inArray(catalogModifierRule.catalogModifierId, otherIds),
          eq(catalogModifierRule.otherCatalogModifierId, catalogModifierId),
        ),
      )
      .limit(1);
    if (reverse) throw badRequestError('catalogModifierRuleInvalid');
  }

  await tx.delete(catalogModifierRule).where(
    and(
      eq(catalogModifierRule.catalogModifierId, catalogModifierId),
      or(
        ...kinds.map((kind) => {
          const ids = idsOf[kind] ?? [];
          return ids.length
            ? or(
                and(
                  eq(catalogModifierRule.kind, kind),
                  notInArray(catalogModifierRule.otherCatalogModifierId, ids),
                ),
                and(
                  ne(catalogModifierRule.kind, kind),
                  inArray(catalogModifierRule.otherCatalogModifierId, ids),
                ),
              )
            : eq(catalogModifierRule.kind, kind);
        }),
      ),
    ),
  );
  if (rules.length)
    await tx
      .insert(catalogModifierRule)
      .values(
        rules.map((rule) => ({ id: uuidv4(), catalogModifierId, ...rule })),
      )
      .onConflictDoNothing();
};

const modifiersWithRulesOn = (
  tx: Transaction,
  condition: SQL,
  ...conditions: SQL[]
) =>
  tx
    .select({
      id: catalogModifier.id,
      name: localizedTextSql(
        catalogModifier.displayName,
        toLanguage(I18nContext.current()?.lang),
      ).mapWith(String),
    })
    .from(catalogModifier)
    .where(
      inArray(
        catalogModifier.id,
        tx
          .select({ id: catalogModifierRule.catalogModifierId })
          .from(catalogModifierRule)
          .where(and(condition, ...conditions)),
      ),
    )
    .orderBy(
      asc(catalogModifier.catalogModifierGroupId),
      asc(catalogModifier.sortOrder),
      asc(catalogModifier.id),
    );

// 覆寫列掛著食譜的門市：這些門市的食譜綁在覆寫列上，刪了覆寫列食譜就會失去綁定，所以擋下
const organizationsWithModifierRecipes = (tx: Transaction, where: SQL) =>
  tx
    .selectDistinct({ id: organization.id, name: organization.name })
    .from(modifier)
    .innerJoin(recipe, eq(recipe.modifierId, modifier.id))
    .innerJoin(menu, eq(menu.id, modifier.menuId))
    .innerJoin(organization, eq(organization.id, menu.organizationId))
    .where(where)
    .orderBy(asc(organization.name), asc(organization.id));

const notExcluded = (
  catalogItemId: AnyColumn | string,
  catalogModifierId: AnyColumn | SQL | string,
) =>
  sql`NOT EXISTS (
    SELECT 1 FROM ${catalogItemExcludedModifier}
    WHERE ${catalogItemExcludedModifier.catalogItemId} = ${catalogItemId}
      AND ${catalogItemExcludedModifier.catalogModifierId} = ${catalogModifierId}
  )`;

// 推薦辣度要對得到品項上可選的辣度選項；固定辣度的品項不能再讓客人選辣度
const assertItemSpiceLevel = async (tx: Transaction, catalogItemId: string) => {
  const [item] = await tx
    .select({
      recommendedSpiceLevel: catalogItem.recommendedSpiceLevel,
      fixedSpiceLevel: catalogItem.fixedSpiceLevel,
    })
    .from(catalogItem)
    .where(eq(catalogItem.id, catalogItemId));
  if (!item?.recommendedSpiceLevel && !item?.fixedSpiceLevel) return;

  const offered = await tx
    .selectDistinct({ spiceLevel: catalogModifier.spiceLevel })
    .from(catalogItemModifierGroup)
    .innerJoin(
      catalogModifier,
      eq(
        catalogModifier.catalogModifierGroupId,
        catalogItemModifierGroup.catalogModifierGroupId,
      ),
    )
    .where(
      and(
        eq(catalogItemModifierGroup.catalogItemId, catalogItemId),
        isNotNull(catalogModifier.spiceLevel),
        notExcluded(catalogItemId, catalogModifier.id),
      ),
    );

  if (item.fixedSpiceLevel && offered.length)
    throw badRequestError('catalogItemFixedSpiceLevelAdjustable');
  if (
    item.recommendedSpiceLevel &&
    !offered.some(({ spiceLevel }) => spiceLevel === item.recommendedSpiceLevel)
  )
    throw badRequestError('catalogItemRecommendedSpiceLevelUnavailable');
};

const assertGroupAllowsSpiceLevel = async (
  tx: Transaction,
  catalogModifierGroupId: string,
  catalogModifierId?: string,
) => {
  const [fixed] = await tx
    .select({ id: catalogItem.id })
    .from(catalogItemModifierGroup)
    .innerJoin(
      catalogItem,
      eq(catalogItem.id, catalogItemModifierGroup.catalogItemId),
    )
    .where(
      and(
        eq(
          catalogItemModifierGroup.catalogModifierGroupId,
          catalogModifierGroupId,
        ),
        isNotNull(catalogItem.fixedSpiceLevel),
        catalogModifierId
          ? notExcluded(catalogItem.id, catalogModifierId)
          : undefined,
      ),
    )
    .limit(1);
  if (fixed) throw badRequestError('catalogModifierGroupHasFixedSpiceItem');
};

const assertSpiceLevelNotRecommended = async (
  tx: Transaction,
  { id, catalogModifierGroupId, spiceLevel }: CatalogModifier,
) => {
  if (!spiceLevel) return;

  assertNoReferences(
    'catalogModifierSpiceLevelRecommended',
    'catalogItems',
    await tx
      .select({
        id: catalogItem.id,
        name: localizedTextSql(
          catalogItem.name,
          toLanguage(I18nContext.current()?.lang),
        ).mapWith(String),
      })
      .from(catalogItemModifierGroup)
      .innerJoin(
        catalogItem,
        eq(catalogItem.id, catalogItemModifierGroup.catalogItemId),
      )
      .where(
        and(
          eq(
            catalogItemModifierGroup.catalogModifierGroupId,
            catalogModifierGroupId,
          ),
          eq(catalogItem.recommendedSpiceLevel, spiceLevel),
          notExcluded(catalogItem.id, id),
          sql`NOT EXISTS (
            SELECT 1 FROM ${catalogItemModifierGroup} linked
            JOIN ${catalogModifier} offered
              ON offered.catalog_modifier_group_id = linked.catalog_modifier_group_id
            WHERE linked.catalog_item_id = ${catalogItem.id}
              AND offered.id <> ${id}
              AND offered.spice_level = ${spiceLevel}
              AND ${notExcluded(catalogItem.id, sql`offered.id`)}
          )`,
        ),
      )
      .orderBy(asc(catalogItem.sortOrder), asc(catalogItem.id)),
  );
};

const rethrowSpiceLevelConstraint = (error: unknown): never => {
  if (
    isCheckViolation(error) &&
    pgConstraint(error) === 'catalogItem_spice_level'
  )
    throw badRequestError('catalogItemSpiceLevelConflict');
  if (
    isUniqueViolation(error) &&
    pgConstraint(error) ===
      'catalogModifier_catalogModifierGroupId_spiceLevel_uidx'
  )
    throw conflictError('catalogModifierSpiceLevelTaken');
  throw error;
};

@Injectable()
export class CatalogService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly imageStorage: ImageStorageService,
    private readonly mediaStorage: MediaStorageService,
  ) {}

  within(tx: Transaction): CatalogService {
    return new CatalogService(
      tx as DrizzleDB,
      this.imageStorage,
      this.mediaStorage,
    );
  }

  // 封面和媒體可以互換位置，兩種路徑的圖片都收
  private async requireUploadedMedia<T extends string | null | undefined>(
    kind: 'catalogItem' | 'catalogModifier',
    cover: T,
    media: CatalogMediaDto[] | undefined,
  ): Promise<T> {
    const kinds = [kind, 'catalogMedia'] as const;
    media?.forEach(({ image }) =>
      this.imageStorage.requireUploaded(kinds, image),
    );

    const image = this.imageStorage.requireUploaded(kinds, cover);
    await this.requireUploadedFiles(media ?? []);

    return image;
  }

  private async requireUploadedFiles(media: CatalogMediaDto[]) {
    const files = media.flatMap(({ type = 'image', url }) => {
      if (!url) return [];
      if (type === 'image') throw imageError('mediaUrlNotAllowed');

      return [{ type, url }];
    });
    if (!files.length) return;

    // 存過的檔案在當時就檢查過，網址的內容也不會變，不必每次儲存都再讀一次
    const stored = await this.db
      .select({ type: catalogMedia.type, url: catalogMedia.url })
      .from(catalogMedia)
      .where(
        inArray(
          catalogMedia.url,
          files.map(({ url }) => url),
        ),
      );
    await Promise.all(
      files
        .filter(
          ({ type, url }) =>
            !stored.some((row) => row.type === type && row.url === url),
        )
        .map(({ type, url }) => this.mediaStorage.requireUploaded(type, url)),
    );
  }

  private async validateParentSection(
    tx: Transaction,
    ownerOrganizationId: string | null,
    parentCatalogSectionId: string | null | undefined,
    sectionId?: string,
  ): Promise<void> {
    if (!parentCatalogSectionId) return;
    if (parentCatalogSectionId === sectionId)
      throw badRequestError('parentCatalogSectionSelf');

    const [parent] = await tx
      .select({ ownerOrganizationId: catalogSection.ownerOrganizationId })
      .from(catalogSection)
      .where(eq(catalogSection.id, parentCatalogSectionId))
      .for('key share');
    if (!parent) throw notFoundError('parentCatalogSectionNotFound');
    if (
      parent.ownerOrganizationId !== null &&
      parent.ownerOrganizationId !== ownerOrganizationId
    )
      throw badRequestError('parentCatalogSectionOwnerMismatch');
    if (!sectionId) return;

    // 兩個分類同時互設為上層時，各自檢查都看不到對方未提交的變更，會形成循環
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('catalog_section_tree', 0))`,
    );
    const { rows: ancestors } = await tx.execute<{ id: string }>(sql`
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_catalog_section_id FROM catalog_section
        WHERE id = ${parentCatalogSectionId}
        UNION
        SELECT s.id, s.parent_catalog_section_id FROM catalog_section s
        JOIN ancestors a ON s.id = a.parent_catalog_section_id
      )
      SELECT id FROM ancestors
    `);
    if (ancestors.some(({ id }) => id === sectionId))
      throw badRequestError('parentCatalogSectionDescendant');
  }

  async assertLocalCatalogAllowed(
    organizationId: string,
    platformAdmin: boolean,
  ): Promise<void> {
    if (platformAdmin) return;

    const [row] = await this.db
      .select({ allowLocalMenuItems: organization.allowLocalMenuItems })
      .from(organization)
      .where(eq(organization.id, organizationId));
    if (!row?.allowLocalMenuItems)
      throw forbiddenError('catalogLocalItemsDisabled');
  }

  async createSection(
    data: CreateCatalogSectionDto,
    ownerOrganizationId: string | null = null,
  ): Promise<CatalogSection> {
    const image = this.imageStorage.requireUploaded(
      'catalogSection',
      data.image,
    );

    return this.db.transaction(async (tx) => {
      await this.validateParentSection(
        tx,
        ownerOrganizationId,
        data.parentCatalogSectionId,
      );

      await tx
        .update(catalogSection)
        .set({ sortOrder: sql`${catalogSection.sortOrder} + 1` })
        .where(
          ownerOrganizationId === null
            ? isNull(catalogSection.ownerOrganizationId)
            : eq(catalogSection.ownerOrganizationId, ownerOrganizationId),
        );

      const [created] = await tx
        .insert(catalogSection)
        .values({
          id: uuidv4(),
          ownerOrganizationId,
          sortOrder: 0,
          ...data,
          image,
        })
        .returning();

      return created;
    });
  }

  sections(): Promise<CatalogSection[]> {
    return this.db.query.catalogSection.findMany({
      orderBy: [
        orderByDirection(catalogSection.ownerOrganizationId, 'asc', 'lowest'),
        asc(catalogSection.sortOrder),
        asc(catalogSection.id),
      ],
    });
  }

  async section(id: string): Promise<CatalogSection> {
    const found = await this.db.query.catalogSection.findFirst({
      where: eq(catalogSection.id, id),
    });
    if (!found) throw notFoundError('catalogSectionNotFound');

    return found;
  }

  async updateSection(
    id: string,
    data: UpdateCatalogSectionDto,
    ownerOrganizationId?: string,
  ): Promise<CatalogSection> {
    const image = this.imageStorage.requireUploaded(
      'catalogSection',
      data.image,
    );

    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ ownerOrganizationId: catalogSection.ownerOrganizationId })
        .from(catalogSection)
        .where(eq(catalogSection.id, id))
        .for('no key update');
      if (
        !current ||
        (ownerOrganizationId !== undefined &&
          current.ownerOrganizationId !== ownerOrganizationId)
      )
        throw notFoundError('catalogSectionNotFound');
      await this.validateParentSection(
        tx,
        current.ownerOrganizationId,
        data.parentCatalogSectionId,
        id,
      );

      const [updated] = await tx
        .update(catalogSection)
        .set({ ...data, image, updatedAt: new Date() })
        .where(eq(catalogSection.id, id))
        .returning();

      return updated;
    });
  }

  async reorderSections(ids: string[]): Promise<void> {
    await reorderSortOrders(
      this.db,
      catalogSection,
      ids,
      isNull(catalogSection.ownerOrganizationId),
    );
  }

  async promoteSection(id: string): Promise<CatalogSection> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(catalogSection)
        .where(eq(catalogSection.id, id))
        .for('no key update');
      if (!current) throw notFoundError('catalogSectionNotFound');
      if (current.ownerOrganizationId === null) return current;

      const lang = toLanguage(I18nContext.current()?.lang);
      assertPromotable(
        await lockExclusive(tx, lang, 'catalogSection', [
          current.parentCatalogSectionId,
        ]),
      );

      await tx
        .update(catalogSection)
        .set({ sortOrder: sql`${catalogSection.sortOrder} + 1` })
        .where(isNull(catalogSection.ownerOrganizationId));
      const [promoted] = await tx
        .update(catalogSection)
        .set({ ownerOrganizationId: null, sortOrder: 0, updatedAt: new Date() })
        .where(eq(catalogSection.id, id))
        .returning();

      return promoted;
    });
  }

  async deleteSection(
    id: string,
    ownerOrganizationId?: string,
  ): Promise<CatalogSection> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ ownerOrganizationId: catalogSection.ownerOrganizationId })
        .from(catalogSection)
        .where(eq(catalogSection.id, id))
        .for('update');
      if (
        !current ||
        (ownerOrganizationId !== undefined &&
          current.ownerOrganizationId !== ownerOrganizationId)
      )
        throw notFoundError('catalogSectionNotFound');

      // https://orm.drizzle.team/docs/query-utils
      if (await tx.$count(catalogItem, eq(catalogItem.catalogSectionId, id)))
        throw conflictError('catalogSectionHasItems');
      if (
        await tx.$count(
          catalogSection,
          eq(catalogSection.parentCatalogSectionId, id),
        )
      )
        throw conflictError('catalogSectionHasSubsections');
      // 本店分類設定列隨目錄分類刪除
      await tx.delete(menuSection).where(eq(menuSection.catalogSectionId, id));

      const [deleted] = await tx
        .delete(catalogSection)
        .where(eq(catalogSection.id, id))
        .returning();

      return deleted;
    });
  }

  async createItem(
    catalogSectionId: string,
    {
      modifierGroupIds,
      excludedModifierIds,
      addOns,
      media,
      ...data
    }: CreateCatalogItemDto,
    ownerOrganizationId: string | null = null,
  ): Promise<WithItemLinks<CatalogItem>> {
    assertPromoDateRange(data.priceSpecification);
    assertPromoWithinPrice(data.suggestedPrice, data.priceSpecification);
    assertItemSection(
      await this.db.query.catalogSection.findFirst({
        where: eq(catalogSection.id, catalogSectionId),
        columns: { ownerOrganizationId: true },
      }),
      ownerOrganizationId,
    );
    const image = await this.requireUploadedMedia(
      'catalogItem',
      data.image,
      media,
    );

    return this.db
      .transaction(async (tx) => {
        await lockItemSection(tx, catalogSectionId, ownerOrganizationId);
        const lockedItems = addOns?.length
          ? await lockItems(tx, targetItemIds(addOns), catalogSectionId)
          : [];
        await shiftItemsDown(tx, catalogSectionId);

        const [created] = await tx
          .insert(catalogItem)
          .values({
            id: uuidv4(),
            ownerOrganizationId,
            catalogSectionId,
            sortOrder: 0,
            ...data,
            image,
            ...resolveDrinkOptions(NEW_MENU_ITEM_DRINK_OPTIONS, data),
          })
          .returning();
        await replaceModifierGroups(tx, created, modifierGroupIds);
        await replaceExcludedModifiers(tx, created, excludedModifierIds);
        await replaceAddOns(tx, created, addOns, lockedItems);
        await replaceMedia(
          tx,
          { catalogItemId: created.id },
          created.image,
          media,
        );
        await assertItemSpiceLevel(tx, created.id);

        return {
          ...created,
          modifierGroupIds: await selectModifierGroupIds(tx, created.id),
          excludedModifierIds: await selectExcludedModifierIds(tx, created.id),
          addOns: await selectAddOns(tx, created.id),
          media: await selectMedia(tx, { catalogItemId: created.id }),
        };
      })
      .catch(rethrowSpiceLevelConstraint);
  }

  async items(catalogSectionId: string): Promise<CatalogItemListRow[]> {
    const found = await this.db.query.catalogSection.findFirst({
      where: eq(catalogSection.id, catalogSectionId),
      columns: { id: true },
    });
    if (!found) throw notFoundError('catalogSectionNotFound');

    const rows = await this.db.query.catalogItem.findMany({
      ...itemLinksQuery,
      where: eq(catalogItem.catalogSectionId, catalogSectionId),
      orderBy: [asc(catalogItem.sortOrder), asc(catalogItem.id)],
    });

    return this.withDrinkFactsMissing(rows.map(withItemLinks));
  }

  async allItems(): Promise<CatalogItemListRow[]> {
    const rows = await this.db.query.catalogItem.findMany({
      ...itemLinksQuery,
      orderBy: [asc(catalogItem.sortOrder), asc(catalogItem.id)],
    });

    return this.withDrinkFactsMissing(rows.map(withItemLinks));
  }

  private async withDrinkFactsMissing(
    items: WithItemLinks<CatalogItem>[],
  ): Promise<CatalogItemListRow[]> {
    const cupModifiers = await this.db
      .select({
        id: catalogModifier.id,
        catalogModifierGroupId: catalogModifier.catalogModifierGroupId,
        cupSize: catalogModifier.cupSize,
      })
      .from(catalogModifier)
      .where(isNotNull(catalogModifier.cupSize));

    return items.map((item) => {
      const cupSizes = [
        DEFAULT_CUP_SIZE,
        ...cupModifiers
          .filter(
            ({ catalogModifierGroupId, id }) =>
              item.modifierGroupIds.includes(catalogModifierGroupId) &&
              !item.excludedModifierIds.includes(id),
          )
          .map(({ cupSize }) => cupSize),
      ];

      return {
        ...item,
        drinkFactsMissing:
          item.servingTemperatures.length > 0 &&
          cupSizes.some(
            (size) =>
              !item.drinkFacts.some(
                ({ cupSize, caffeineMaxMg, sugarMaxG, caloriesMaxKcal }) =>
                  cupSize === size &&
                  caffeineMaxMg !== null &&
                  sugarMaxG !== null &&
                  caloriesMaxKcal !== null,
              ),
          ),
      };
    });
  }

  async item(id: string): Promise<WithItemLinks<CatalogItem>> {
    const found = await this.db.query.catalogItem.findFirst({
      ...itemLinksQuery,
      where: eq(catalogItem.id, id),
    });
    if (!found) throw notFoundError('catalogItemNotFound');

    return withItemLinks(found);
  }

  async updateItem(
    id: string,
    {
      modifierGroupIds,
      excludedModifierIds,
      addOns,
      media,
      catalogSectionId,
      ...data
    }: UpdateCatalogItemDto,
    ownerOrganizationId?: string,
  ): Promise<WithItemLinks<CatalogItem>> {
    assertPromoDateRange(data.priceSpecification);
    const touchesDrinkOptions = DRINK_OPTION_FIELDS.some(
      (field) => data[field] !== undefined,
    );
    const image = await this.requireUploadedMedia(
      'catalogItem',
      data.image,
      media,
    );

    return this.db
      .transaction(async (tx) => {
        const lockedItems = addOns
          ? await lockItems(tx, [id, ...targetItemIds(addOns)])
          : [];
        const [current] =
          touchesDrinkOptions ||
          catalogSectionId !== undefined ||
          ownerOrganizationId !== undefined
            ? await tx
                .select({
                  ownerOrganizationId: catalogItem.ownerOrganizationId,
                  catalogSectionId: catalogItem.catalogSectionId,
                  servingTemperatures: catalogItem.servingTemperatures,
                  recommendedServingTemperatureLevel:
                    catalogItem.recommendedServingTemperatureLevel,
                  sweetness: catalogItem.sweetness,
                  fixedSweetnessLevel: catalogItem.fixedSweetnessLevel,
                  recommendedSweetnessLevel:
                    catalogItem.recommendedSweetnessLevel,
                })
                .from(catalogItem)
                .where(eq(catalogItem.id, id))
                .for('update')
            : [];
        if (
          ownerOrganizationId !== undefined &&
          current?.ownerOrganizationId !== ownerOrganizationId
        )
          throw notFoundError('catalogItemNotFound');
        const movesSection =
          current &&
          catalogSectionId !== undefined &&
          current.catalogSectionId !== catalogSectionId;
        if (movesSection) {
          await lockItemSection(
            tx,
            catalogSectionId,
            current.ownerOrganizationId,
          );
          await shiftItemsDown(tx, catalogSectionId);
        }

        const [updated] = await tx
          .update(catalogItem)
          .set({
            ...data,
            image,
            ...(touchesDrinkOptions &&
              current &&
              resolveDrinkOptions(current, data)),
            ...(movesSection && { catalogSectionId, sortOrder: 0 }),
            updatedAt: new Date(),
          })
          .where(eq(catalogItem.id, id))
          .returning();
        if (!updated) throw notFoundError('catalogItemNotFound');
        if (
          data.suggestedPrice !== undefined ||
          data.priceSpecification !== undefined
        )
          assertPromoWithinPrice(
            updated.suggestedPrice,
            updated.priceSpecification,
          );
        await replaceModifierGroups(tx, updated, modifierGroupIds);
        await replaceExcludedModifiers(tx, updated, excludedModifierIds);
        await replaceAddOns(tx, updated, addOns, lockedItems);
        await replaceMedia(tx, { catalogItemId: id }, updated.image, media);
        await assertItemSpiceLevel(tx, id);

        return {
          ...updated,
          modifierGroupIds: await selectModifierGroupIds(tx, id),
          excludedModifierIds: await selectExcludedModifierIds(tx, id),
          addOns: await selectAddOns(tx, id),
          media: await selectMedia(tx, { catalogItemId: id }),
        };
      })
      .catch(rethrowSpiceLevelConstraint);
  }

  async reorderItems(catalogSectionId: string, ids: string[]): Promise<void> {
    await reorderSortOrders(
      this.db,
      catalogItem,
      ids,
      eq(catalogItem.catalogSectionId, catalogSectionId),
    );
  }

  async promoteItem(id: string): Promise<WithItemLinks<CatalogItem>> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(catalogItem)
        .where(eq(catalogItem.id, id))
        .for('no key update');
      if (!current) throw notFoundError('catalogItemNotFound');

      const promoted =
        current.ownerOrganizationId === null
          ? current
          : await this.promoteExclusiveItem(tx, current);

      return {
        ...promoted,
        modifierGroupIds: await selectModifierGroupIds(tx, id),
        excludedModifierIds: await selectExcludedModifierIds(tx, id),
        addOns: await selectAddOns(tx, id),
        media: await selectMedia(tx, { catalogItemId: id }),
      };
    });
  }

  private async promoteExclusiveItem(
    tx: Transaction,
    { id, catalogSectionId }: CatalogItem,
  ): Promise<CatalogItem> {
    const lang = toLanguage(I18nContext.current()?.lang);
    const options = [
      ...(await selectAddOns(tx, id)),
      ...(await loadComboGroups(tx, [id])).flatMap(({ choices }) =>
        choices.map(toComboChoice),
      ),
    ];
    assertPromotable([
      ...(await lockExclusive(tx, lang, 'catalogSection', [catalogSectionId])),
      ...(await tx
        .select({
          id: catalogModifierGroup.id,
          name: localizedTextSql(
            catalogModifierGroup.displayName,
            lang,
          ).mapWith(String),
        })
        .from(catalogItemModifierGroup)
        .innerJoin(
          catalogModifierGroup,
          eq(
            catalogModifierGroup.id,
            catalogItemModifierGroup.catalogModifierGroupId,
          ),
        )
        .where(
          and(
            eq(catalogItemModifierGroup.catalogItemId, id),
            isNotNull(catalogModifierGroup.ownerOrganizationId),
          ),
        )
        .orderBy(
          asc(catalogItemModifierGroup.sortOrder),
          asc(catalogModifierGroup.id),
        )
        .for('key share', { of: catalogModifierGroup })
        .then(promotionDependencies('catalogModifierGroup'))),
      ...(await tx
        .select({
          id: catalogModifierGroup.id,
          name: localizedTextSql(
            catalogModifierGroup.displayName,
            lang,
          ).mapWith(String),
        })
        .from(catalogItemExcludedModifier)
        .innerJoin(
          catalogModifier,
          eq(catalogModifier.id, catalogItemExcludedModifier.catalogModifierId),
        )
        .innerJoin(
          catalogModifierGroup,
          eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
        )
        .where(
          and(
            eq(catalogItemExcludedModifier.catalogItemId, id),
            isNotNull(catalogModifierGroup.ownerOrganizationId),
          ),
        )
        .orderBy(
          asc(catalogModifierGroup.sortOrder),
          asc(catalogModifierGroup.id),
        )
        .for('key share', { of: catalogModifierGroup })
        .then(promotionDependencies('catalogModifierGroup'))),
      ...(await lockExclusive(
        tx,
        lang,
        'catalogItem',
        options.map((option) => option.catalogItemId),
      )),
      ...(await lockExclusive(
        tx,
        lang,
        'catalogSection',
        options.map((option) => option.catalogSectionId),
      )),
    ]);

    const [promoted] = await tx
      .update(catalogItem)
      .set({ ownerOrganizationId: null, updatedAt: new Date() })
      .where(eq(catalogItem.id, id))
      .returning();

    return promoted;
  }

  async deleteItem(
    id: string,
    ownerOrganizationId?: string,
  ): Promise<WithItemLinks<CatalogItem>> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ ownerOrganizationId: catalogItem.ownerOrganizationId })
        .from(catalogItem)
        .where(eq(catalogItem.id, id))
        .for('update');
      if (
        !current ||
        (ownerOrganizationId !== undefined &&
          current.ownerOrganizationId !== ownerOrganizationId)
      )
        throw notFoundError('catalogItemNotFound');

      // 鎖住上架列與它們的 offer，避免判斷完到刪除之間有門市重新上架
      await tx
        .select({ id: offer.id })
        .from(offer)
        .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
        .where(eq(menuItem.catalogItemId, id))
        .orderBy(asc(offer.id))
        .for('update');
      const organizations = await tx
        .selectDistinct({ id: organization.id, name: organization.name })
        .from(menuItem)
        .innerJoin(menu, eq(menu.id, menuItem.menuId))
        .innerJoin(organization, eq(organization.id, menu.organizationId))
        .where(and(eq(menuItem.catalogItemId, id), listingStillSold))
        .orderBy(asc(organization.name), asc(organization.id));
      assertNoReferences('catalogItemListed', 'organizations', organizations);
      if (await tx.$count(prepaidPlan, eq(prepaidPlan.catalogItemId, id)))
        throw conflictError('catalogItemHasPrepaidPlan');
      const modifierGroupIds = await selectModifierGroupIds(tx, id);
      const excludedModifierIds = await selectExcludedModifierIds(tx, id);
      const addOns = await selectAddOns(tx, id);
      const media = await selectMedia(tx, { catalogItemId: id });

      // 剩下的都是已下架的上架列：連同 offer 一起刪（cascade），它們的食譜失去綁定（set null）
      const listings = await tx
        .select({ id: menuItem.id })
        .from(menuItem)
        .where(eq(menuItem.catalogItemId, id))
        .orderBy(asc(menuItem.id));
      for (const listing of listings)
        await deleteRetainingReferences(tx, 'menu_item', listing.id, () =>
          tx.delete(menuItem).where(eq(menuItem.id, listing.id)),
        );
      const [deleted] = await tx
        .delete(catalogItem)
        .where(eq(catalogItem.id, id))
        .returning();

      return {
        ...deleted,
        modifierGroupIds,
        excludedModifierIds,
        addOns,
        media,
      };
    });
  }

  async createComboGroup(
    catalogItemId: string,
    { choices, ...data }: CreateCatalogItemComboGroupDto,
    ownerOrganizationId?: string,
  ): Promise<WithComboChoices> {
    validateSelectionCounts(
      data.minSelectionCount ?? 1,
      data.maxSelectionCount ?? 1,
    );

    return this.db.transaction(async (tx) => {
      const { item, lockedItems } = await lockComboItem(
        tx,
        catalogItemId,
        ownerOrganizationId,
        'catalogItemNotFound',
        choices,
      );
      await assertNotOffered(tx, catalogItemId);

      await tx
        .update(catalogItemComboGroup)
        .set({ sortOrder: sql`${catalogItemComboGroup.sortOrder} + 1` })
        .where(eq(catalogItemComboGroup.catalogItemId, catalogItemId));
      const [created] = await tx
        .insert(catalogItemComboGroup)
        .values({ id: uuidv4(), catalogItemId, sortOrder: 0, ...data })
        .returning();
      await replaceComboChoices(tx, item, created.id, choices, lockedItems);
      assertEnoughChoices(choices, created.minSelectionCount);

      return {
        ...created,
        choices: await selectComboChoices(tx, created.id),
      };
    });
  }

  async combosOffering(
    catalogItemId: string,
  ): Promise<Pick<CatalogItem, 'id' | 'name'>[]> {
    const item = await this.db.query.catalogItem.findFirst({
      where: eq(catalogItem.id, catalogItemId),
      columns: { id: true },
    });
    if (!item) throw notFoundError('catalogItemNotFound');

    return this.db
      .select({ id: catalogItem.id, name: catalogItem.name })
      .from(catalogItem)
      .where(
        exists(
          this.db
            .select({ id: catalogItemComboChoice.id })
            .from(catalogItemComboChoice)
            .innerJoin(
              catalogItemComboGroup,
              eq(
                catalogItemComboGroup.id,
                catalogItemComboChoice.catalogItemComboGroupId,
              ),
            )
            .where(
              and(
                eq(catalogItemComboGroup.catalogItemId, catalogItem.id),
                eq(catalogItemComboChoice.choiceCatalogItemId, catalogItemId),
              ),
            ),
        ),
      )
      .orderBy(asc(catalogItem.sortOrder), asc(catalogItem.id));
  }

  async comboGroups(catalogItemId: string): Promise<WithComboChoices[]> {
    const found = await this.db.query.catalogItem.findFirst({
      where: eq(catalogItem.id, catalogItemId),
      columns: { id: true },
    });
    if (!found) throw notFoundError('catalogItemNotFound');

    return (await loadComboGroups(this.db, [catalogItemId])).map((group) => ({
      ...group,
      choices: group.choices.map(toComboChoice),
    }));
  }

  async updateComboGroup(
    id: string,
    { choices, ...data }: UpdateCatalogItemComboGroupDto,
    ownerOrganizationId?: string,
  ): Promise<WithComboChoices> {
    return this.db.transaction(async (tx) => {
      const { item, lockedItems, group } = await lockComboGroup(
        tx,
        id,
        ownerOrganizationId,
        choices,
      );
      validateSelectionCounts(
        data.minSelectionCount ?? group.minSelectionCount,
        data.maxSelectionCount ?? group.maxSelectionCount,
      );

      const [updated] = await tx
        .update(catalogItemComboGroup)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(catalogItemComboGroup.id, id))
        .returning();
      await replaceComboChoices(tx, item, id, choices, lockedItems);
      const saved = await selectComboChoices(tx, id);
      if (choices || data.minSelectionCount !== undefined)
        assertEnoughChoices(saved, updated.minSelectionCount);

      return { ...updated, choices: saved };
    });
  }

  async reorderComboGroups(
    catalogItemId: string,
    ids: string[],
    ownerOrganizationId?: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockComboItem(
        tx,
        catalogItemId,
        ownerOrganizationId,
        'catalogItemNotFound',
      );
      await reorderSortOrders(
        tx,
        catalogItemComboGroup,
        ids,
        eq(catalogItemComboGroup.catalogItemId, catalogItemId),
      );
    });
  }

  async deleteComboGroup(
    id: string,
    ownerOrganizationId?: string,
  ): Promise<WithComboChoices> {
    return this.db.transaction(async (tx) => {
      const { group } = await lockComboGroup(tx, id, ownerOrganizationId);
      const choices = await selectComboChoices(tx, id);
      await tx
        .delete(catalogItemComboGroup)
        .where(eq(catalogItemComboGroup.id, id));

      return { ...group, choices };
    });
  }

  async createModifierGroup(
    data: CreateCatalogModifierGroupDto,
    ownerOrganizationId: string | null = null,
  ): Promise<CatalogModifierGroup> {
    validateSelectionCounts(
      data.minSelectionCount ?? 0,
      data.maxSelectionCount ?? null,
    );

    return this.db.transaction(async (tx) => {
      await tx
        .update(catalogModifierGroup)
        .set({ sortOrder: sql`${catalogModifierGroup.sortOrder} + 1` })
        .where(
          ownerOrganizationId === null
            ? isNull(catalogModifierGroup.ownerOrganizationId)
            : eq(catalogModifierGroup.ownerOrganizationId, ownerOrganizationId),
        );

      const [created] = await tx
        .insert(catalogModifierGroup)
        .values({ id: uuidv4(), ownerOrganizationId, sortOrder: 0, ...data })
        .returning();

      return created;
    });
  }

  modifierGroups(): Promise<CatalogModifierGroup[]> {
    return this.db.query.catalogModifierGroup.findMany({
      orderBy: [
        orderByDirection(
          catalogModifierGroup.ownerOrganizationId,
          'asc',
          'lowest',
        ),
        asc(catalogModifierGroup.sortOrder),
        asc(catalogModifierGroup.id),
      ],
    });
  }

  async modifierGroup(id: string): Promise<CatalogModifierGroup> {
    const found = await this.db.query.catalogModifierGroup.findFirst({
      where: eq(catalogModifierGroup.id, id),
    });
    if (!found) throw notFoundError('catalogModifierGroupNotFound');

    return found;
  }

  async updateModifierGroup(
    id: string,
    data: UpdateCatalogModifierGroupDto,
    ownerOrganizationId?: string,
  ): Promise<CatalogModifierGroup> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          ownerOrganizationId: catalogModifierGroup.ownerOrganizationId,
          minSelectionCount: catalogModifierGroup.minSelectionCount,
          maxSelectionCount: catalogModifierGroup.maxSelectionCount,
        })
        .from(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, id))
        .for('update');
      if (
        !current ||
        (ownerOrganizationId !== undefined &&
          current.ownerOrganizationId !== ownerOrganizationId)
      )
        throw notFoundError('catalogModifierGroupNotFound');
      validateSelectionCounts(
        data.minSelectionCount ?? current.minSelectionCount,
        data.maxSelectionCount === undefined
          ? current.maxSelectionCount
          : data.maxSelectionCount,
      );

      const [updated] = await tx
        .update(catalogModifierGroup)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(catalogModifierGroup.id, id))
        .returning();
      if (updated.minSelectionCount > current.minSelectionCount)
        await assertEnoughModifiers(tx, id, updated.minSelectionCount);

      return updated;
    });
  }

  async reorderModifierGroups(ids: string[]): Promise<void> {
    await reorderSortOrders(
      this.db,
      catalogModifierGroup,
      ids,
      isNull(catalogModifierGroup.ownerOrganizationId),
    );
  }

  async promoteModifierGroup(id: string): Promise<CatalogModifierGroup> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, id))
        .for('no key update');
      if (!current) throw notFoundError('catalogModifierGroupNotFound');
      if (current.ownerOrganizationId === null) return current;

      await lockModifierRules(tx);
      const lang = toLanguage(I18nContext.current()?.lang);
      assertPromotable(
        await tx
          .select({
            id: catalogModifierGroup.id,
            name: localizedTextSql(
              catalogModifierGroup.displayName,
              lang,
            ).mapWith(String),
          })
          .from(catalogModifierGroup)
          .where(
            and(
              ne(catalogModifierGroup.id, id),
              isNotNull(catalogModifierGroup.ownerOrganizationId),
              inArray(
                catalogModifierGroup.id,
                tx
                  .select({ id: catalogModifier.catalogModifierGroupId })
                  .from(catalogModifier)
                  .where(
                    inArray(
                      catalogModifier.id,
                      tx
                        .select({
                          id: catalogModifierRule.otherCatalogModifierId,
                        })
                        .from(catalogModifierRule)
                        .where(
                          inArray(
                            catalogModifierRule.catalogModifierId,
                            tx
                              .select({ id: catalogModifier.id })
                              .from(catalogModifier)
                              .where(
                                eq(catalogModifier.catalogModifierGroupId, id),
                              ),
                          ),
                        ),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(
            asc(catalogModifierGroup.sortOrder),
            asc(catalogModifierGroup.id),
          )
          .for('key share')
          .then(promotionDependencies('catalogModifierGroup')),
      );

      await tx
        .update(catalogModifierGroup)
        .set({ sortOrder: sql`${catalogModifierGroup.sortOrder} + 1` })
        .where(isNull(catalogModifierGroup.ownerOrganizationId));
      const [promoted] = await tx
        .update(catalogModifierGroup)
        .set({ ownerOrganizationId: null, sortOrder: 0, updatedAt: new Date() })
        .where(eq(catalogModifierGroup.id, id))
        .returning();

      return promoted;
    });
  }

  async deleteModifierGroup(
    id: string,
    ownerOrganizationId?: string,
  ): Promise<CatalogModifierGroup> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          ownerOrganizationId: catalogModifierGroup.ownerOrganizationId,
        })
        .from(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, id))
        .for('update');
      if (
        !current ||
        (ownerOrganizationId !== undefined &&
          current.ownerOrganizationId !== ownerOrganizationId)
      )
        throw notFoundError('catalogModifierGroupNotFound');
      await tx
        .select({ id: catalogModifier.id })
        .from(catalogModifier)
        .where(eq(catalogModifier.catalogModifierGroupId, id))
        .orderBy(asc(catalogModifier.id))
        .for('update');

      const lang = toLanguage(I18nContext.current()?.lang);
      assertNoReferences(
        'catalogModifierGroupLinked',
        'catalogItems',
        await tx
          .select({
            id: catalogItem.id,
            name: localizedTextSql(catalogItem.name, lang).mapWith(String),
          })
          .from(catalogItemModifierGroup)
          .innerJoin(
            catalogItem,
            eq(catalogItem.id, catalogItemModifierGroup.catalogItemId),
          )
          .where(eq(catalogItemModifierGroup.catalogModifierGroupId, id))
          .orderBy(asc(catalogItem.sortOrder), asc(catalogItem.id)),
      );
      const overridesOfGroup = inArray(
        modifier.catalogModifierId,
        tx
          .select({ id: catalogModifier.id })
          .from(catalogModifier)
          .where(eq(catalogModifier.catalogModifierGroupId, id)),
      );
      // 鎖住門市覆寫列，避免判斷完到刪除之間有門市替它建食譜
      await tx
        .select({ id: modifier.id })
        .from(modifier)
        .where(overridesOfGroup)
        .orderBy(asc(modifier.id))
        .for('update');
      assertNoReferences(
        'catalogModifierGroupInUse',
        'organizations',
        await organizationsWithModifierRecipes(tx, overridesOfGroup),
      );
      const groupModifierIds = tx
        .select({ id: catalogModifier.id })
        .from(catalogModifier)
        .where(eq(catalogModifier.catalogModifierGroupId, id));
      assertNoReferences(
        'catalogModifierReferencedByRules',
        'catalogModifiers',
        await modifiersWithRulesOn(
          tx,
          inArray(catalogModifierRule.otherCatalogModifierId, groupModifierIds),
          notInArray(catalogModifierRule.catalogModifierId, groupModifierIds),
        ),
      );

      await tx.delete(modifier).where(overridesOfGroup);
      const [deleted] = await tx
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, id))
        .returning();

      return deleted;
    });
  }

  async createModifier(
    catalogModifierGroupId: string,
    {
      requiresModifierIds,
      excludesModifierIds,
      media,
      ...data
    }: CreateCatalogModifierDto,
    ownerOrganizationId?: string,
  ): Promise<CatalogModifier & ModifierLinks> {
    const found = await this.modifierGroup(catalogModifierGroupId);
    if (
      ownerOrganizationId !== undefined &&
      found.ownerOrganizationId !== ownerOrganizationId
    )
      throw notFoundError('catalogModifierGroupNotFound');
    const image = await this.requireUploadedMedia(
      'catalogModifier',
      data.image,
      media,
    );

    return this.db
      .transaction(async (tx) => {
        const [group] = await tx
          .select({
            ownerOrganizationId: catalogModifierGroup.ownerOrganizationId,
          })
          .from(catalogModifierGroup)
          .where(eq(catalogModifierGroup.id, catalogModifierGroupId))
          .for(ownerOrganizationId === undefined ? 'key share' : 'share');
        if (
          !group ||
          (ownerOrganizationId !== undefined &&
            group.ownerOrganizationId !== ownerOrganizationId)
        )
          throw notFoundError('catalogModifierGroupNotFound');

        if (data.spiceLevel)
          await assertGroupAllowsSpiceLevel(tx, catalogModifierGroupId);

        await tx
          .update(catalogModifier)
          .set({ sortOrder: sql`${catalogModifier.sortOrder} + 1` })
          .where(
            eq(catalogModifier.catalogModifierGroupId, catalogModifierGroupId),
          );

        const [created] = await tx
          .insert(catalogModifier)
          .values({
            id: uuidv4(),
            catalogModifierGroupId,
            sortOrder: 0,
            ...data,
            image,
          })
          .returning();
        await replaceModifierRules(tx, created.id, {
          requires: requiresModifierIds,
          excludes: excludesModifierIds,
        });
        await replaceMedia(
          tx,
          { catalogModifierId: created.id },
          created.image,
          media,
        );

        return {
          ...created,
          ...(await selectModifierLinks(tx, created.id)),
        };
      })
      .catch(rethrowSpiceLevelConstraint);
  }

  async modifiers(
    catalogModifierGroupId: string,
  ): Promise<(CatalogModifier & ModifierLinks)[]> {
    await this.modifierGroup(catalogModifierGroupId);

    const rows = await this.db.query.catalogModifier.findMany({
      ...modifierLinksQuery,
      where: eq(catalogModifier.catalogModifierGroupId, catalogModifierGroupId),
      orderBy: [asc(catalogModifier.sortOrder), asc(catalogModifier.id)],
    });

    return rows.map(withModifierLinks);
  }

  async allModifiers(): Promise<(CatalogModifier & ModifierLinks)[]> {
    const rows = await this.db.query.catalogModifier.findMany({
      ...modifierLinksQuery,
      orderBy: [asc(catalogModifier.sortOrder), asc(catalogModifier.id)],
    });

    return rows.map(withModifierLinks);
  }

  async modifier(id: string): Promise<CatalogModifier & ModifierLinks> {
    const found = await this.db.query.catalogModifier.findFirst({
      ...modifierLinksQuery,
      where: eq(catalogModifier.id, id),
    });
    if (!found) throw notFoundError('catalogModifierNotFound');

    return withModifierLinks(found);
  }

  async updateModifier(
    id: string,
    {
      requiresModifierIds,
      excludesModifierIds,
      media,
      ...data
    }: UpdateCatalogModifierDto,
    ownerOrganizationId?: string,
  ): Promise<CatalogModifier & ModifierLinks> {
    const image = await this.requireUploadedMedia(
      'catalogModifier',
      data.image,
      media,
    );

    return this.db
      .transaction(async (tx) => {
        const current = await lockOwnedModifier(
          tx,
          id,
          ownerOrganizationId,
          'no key update',
        );
        if (
          data.spiceLevel !== undefined &&
          data.spiceLevel !== current.spiceLevel
        )
          await assertSpiceLevelNotRecommended(tx, current);

        const [updated] = await tx
          .update(catalogModifier)
          .set({ ...data, image, updatedAt: new Date() })
          .where(eq(catalogModifier.id, id))
          .returning();
        if (!updated) throw notFoundError('catalogModifierNotFound');
        if (data.spiceLevel)
          await assertGroupAllowsSpiceLevel(
            tx,
            updated.catalogModifierGroupId,
            id,
          );
        await replaceModifierRules(tx, id, {
          requires: requiresModifierIds,
          excludes: excludesModifierIds,
        });
        await replaceMedia(tx, { catalogModifierId: id }, updated.image, media);

        return { ...updated, ...(await selectModifierLinks(tx, id)) };
      })
      .catch(rethrowSpiceLevelConstraint);
  }

  async reorderModifiers(
    catalogModifierGroupId: string,
    ids: string[],
  ): Promise<void> {
    await reorderSortOrders(
      this.db,
      catalogModifier,
      ids,
      eq(catalogModifier.catalogModifierGroupId, catalogModifierGroupId),
    );
  }

  async deleteModifier(
    id: string,
    ownerOrganizationId?: string,
  ): Promise<CatalogModifier & ModifierLinks> {
    return this.db.transaction(async (tx) => {
      // 先鎖群組，同時刪同一群組的兩個選項時才不會各自算到對方還在
      const [group] = await tx
        .select({
          id: catalogModifierGroup.id,
          minSelectionCount: catalogModifierGroup.minSelectionCount,
        })
        .from(catalogModifier)
        .innerJoin(
          catalogModifierGroup,
          eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
        )
        .where(eq(catalogModifier.id, id))
        .for('no key update', { of: catalogModifierGroup });
      const current = await lockOwnedModifier(tx, id, ownerOrganizationId);
      // 鎖住門市覆寫列，避免判斷完到刪除之間有門市替它建食譜
      await tx
        .select({ id: modifier.id })
        .from(modifier)
        .where(eq(modifier.catalogModifierId, id))
        .orderBy(asc(modifier.id))
        .for('update');

      assertNoReferences(
        'catalogModifierInUse',
        'organizations',
        await organizationsWithModifierRecipes(
          tx,
          eq(modifier.catalogModifierId, id),
        ),
      );
      assertNoReferences(
        'catalogModifierReferencedByRules',
        'catalogModifiers',
        await modifiersWithRulesOn(
          tx,
          eq(catalogModifierRule.otherCatalogModifierId, id),
        ),
      );
      await assertSpiceLevelNotRecommended(tx, current);
      const links = await selectModifierLinks(tx, id);

      // 沒有食譜的覆寫列只是門市的價格與供應狀態，隨目錄選項一起刪
      await tx.delete(modifier).where(eq(modifier.catalogModifierId, id));
      const [deleted] = await tx
        .delete(catalogModifier)
        .where(eq(catalogModifier.id, id))
        .returning();
      await assertEnoughModifiers(tx, group.id, group.minSelectionCount);

      return { ...deleted, ...links };
    });
  }
}
