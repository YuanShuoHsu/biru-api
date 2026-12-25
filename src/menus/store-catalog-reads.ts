import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { toMedia } from '../catalog/catalog-media.js';
import type { CatalogMediaResponseDto } from '../catalog/dto/catalog-media.dto.js';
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
  catalogSection,
  type CatalogModifier,
  type CatalogModifierGroup,
} from '../db/schema/catalog.js';
import {
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
  type ItemAvailability,
  type Modifier,
  type Offer,
  type PriceSpecification,
} from '../db/schema/menus.js';
import { orderModeEnum } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { toModifierRules, type ModifierRules } from './modifier-rules.js';
import { activePromoPrice, storePriceSpecification } from './store-price.js';

type Db = Pick<DrizzleDB, 'query' | 'select'>;
type Select = Pick<DrizzleDB, 'select'>;

export type StoreModifierOverride = Pick<
  Modifier,
  | 'availability'
  | 'availableModes'
  | 'catalogModifierId'
  | 'dailyLimit'
  | 'eligibleQuantity'
  | 'id'
  | 'inventoryLevel'
  | 'priceAdjustment'
  | 'updatedAt'
>;

// 巢狀查詢讀出的 numeric 經過 JSON，不補零（120、15）；扁平查詢補到兩位（120.00）。
// 跟隨品牌時用目錄的值補上，寫法照被補的那一邊，回應才不會因為改成跟隨品牌而變
const nestedNumeric = (value: string | null) =>
  value === null ? null : String(Number(value));
export const flatNumeric = (value: string | null) =>
  value === null ? null : Number(value).toFixed(2);

export const later = (...dates: Date[]): Date =>
  dates.reduce((latest, date) => (date > latest ? date : latest));

export const storeModifier = <
  Mod extends Pick<
    CatalogModifier,
    | 'id'
    | 'catalogModifierGroupId'
    | 'priceAdjustment'
    | 'createdAt'
    | 'updatedAt'
  >,
>(
  catalogRow: Mod,
  override: StoreModifierOverride | undefined,
) => ({
  ...catalogRow,
  catalogModifierId: catalogRow.id,
  modifierGroupId: catalogRow.catalogModifierGroupId,
  priceAdjustment:
    override?.priceAdjustment ?? flatNumeric(catalogRow.priceAdjustment),
  availability: (override?.availability ?? 'InStock') as ItemAvailability,
  availableModes: override?.availableModes ?? [...orderModeEnum.enumValues],
  inventoryLevel: override?.inventoryLevel ?? null,
  dailyLimit: override?.dailyLimit ?? null,
  eligibleQuantity: override?.eligibleQuantity ?? null,
  updatedAt: override
    ? later(catalogRow.updatedAt, override.updatedAt)
    : catalogRow.updatedAt,
});

type CatalogPrice = {
  suggestedPrice: string | null;
  priceSpecification: PriceSpecification | null;
};

export const listedOffer = <Row extends Offer>(
  row: Row,
  catalogRow: CatalogPrice,
  at: Date,
): Row => {
  const priceSpecification = storePriceSpecification(row, catalogRow);
  if (row.price !== null) return { ...row, priceSpecification };

  return {
    ...row,
    price: nestedNumeric(catalogRow.suggestedPrice),
    priceSpecification:
      activePromoPrice(priceSpecification, at) === null &&
      activePromoPrice(catalogRow.priceSpecification, at) !== null
        ? catalogRow.priceSpecification
        : (priceSpecification ?? catalogRow.priceSpecification),
  };
};

export const loadModifierOverrides = async (
  db: Db,
  menuId: string,
): Promise<Map<string, StoreModifierOverride>> => {
  const rows = await db
    .select({
      availability: modifier.availability,
      availableModes: modifier.availableModes,
      catalogModifierId: modifier.catalogModifierId,
      dailyLimit: modifier.dailyLimit,
      eligibleQuantity: modifier.eligibleQuantity,
      id: modifier.id,
      inventoryLevel: modifier.inventoryLevel,
      priceAdjustment: modifier.priceAdjustment,
      updatedAt: modifier.updatedAt,
    })
    .from(modifier)
    .where(eq(modifier.menuId, menuId));
  return new Map(rows.map((row) => [row.catalogModifierId, row]));
};

export const loadHiddenSectionIds = async (
  db: Db,
  menuId: string,
): Promise<Set<string>> => {
  const rows = await db
    .select({ catalogSectionId: menuSection.catalogSectionId })
    .from(menuSection)
    .where(and(eq(menuSection.menuId, menuId), eq(menuSection.hidden, true)));
  return new Set(rows.map(({ catalogSectionId }) => catalogSectionId));
};

export const isSectionHidden = (
  parentSectionIdOf: Map<string, string | null>,
  hiddenSectionIds: ReadonlySet<string>,
  sectionId: string | null,
): boolean => {
  const seen = new Set<string>();
  for (
    let id = sectionId;
    id && !seen.has(id);
    id = parentSectionIdOf.get(id) ?? null
  ) {
    if (hiddenSectionIds.has(id)) return true;
    seen.add(id);
  }
  return false;
};

export const loadSectionParents = async (
  db: Select,
  organizationId: string,
): Promise<Map<string, string | null>> => {
  const rows = await db
    .select({
      id: catalogSection.id,
      parentCatalogSectionId: catalogSection.parentCatalogSectionId,
    })
    .from(catalogSection)
    .where(ownedByStore(catalogSection.ownerOrganizationId, organizationId));
  return new Map(
    rows.map(({ id, parentCatalogSectionId }) => [id, parentCatalogSectionId]),
  );
};

export const loadListings = (db: Db, menuId: string) =>
  db.query.menuItem.findMany({
    columns: {
      id: true,
      menuId: true,
      catalogItemId: true,
      availableModes: true,
      createdAt: true,
      updatedAt: true,
    },
    where: eq(menuItem.menuId, menuId),
    with: { offers: { orderBy: [asc(offer.createdAt), asc(offer.id)] } },
  });

export const loadItemModifierGroups = (db: Db, catalogItemIds: string[]) =>
  catalogItemIds.length > 0
    ? db.query.catalogItemModifierGroup.findMany({
        where: inArray(catalogItemModifierGroup.catalogItemId, catalogItemIds),
        orderBy: [
          asc(catalogItemModifierGroup.sortOrder),
          asc(catalogItemModifierGroup.id),
        ],
        with: {
          catalogModifierGroup: {
            with: {
              modifiers: {
                orderBy: [
                  asc(catalogModifier.sortOrder),
                  asc(catalogModifier.id),
                ],
              },
            },
          },
        },
      })
    : Promise.resolve([]);

export type ItemModifierGroupRow = {
  catalogItemId: string;
  sortOrder: number;
  catalogModifierGroup: CatalogModifierGroup & {
    modifiers: CatalogModifier[];
  };
};

export const loadAddOns = (db: Db, catalogItemIds: string[]) =>
  catalogItemIds.length > 0
    ? db.query.catalogItemAddOn.findMany({
        where: inArray(catalogItemAddOn.catalogItemId, catalogItemIds),
        orderBy: [asc(catalogItemAddOn.sortOrder), asc(catalogItemAddOn.id)],
      })
    : Promise.resolve([]);

export const loadComboGroups = (db: Db, catalogItemIds: string[]) =>
  catalogItemIds.length > 0
    ? db.query.catalogItemComboGroup.findMany({
        where: inArray(catalogItemComboGroup.catalogItemId, catalogItemIds),
        orderBy: [
          asc(catalogItemComboGroup.sortOrder),
          asc(catalogItemComboGroup.id),
        ],
        with: {
          choices: {
            orderBy: [
              asc(catalogItemComboChoice.sortOrder),
              asc(catalogItemComboChoice.id),
            ],
          },
        },
      })
    : Promise.resolve([]);

export const loadMedia = async (
  db: Db,
  catalogItemIds: string[],
  catalogModifierIds: string[],
): Promise<Map<string, CatalogMediaResponseDto[]>> => {
  const rows = await db
    .select()
    .from(catalogMedia)
    .where(
      or(
        inArray(catalogMedia.catalogItemId, catalogItemIds),
        inArray(catalogMedia.catalogModifierId, catalogModifierIds),
      ),
    )
    .orderBy(asc(catalogMedia.sortOrder), asc(catalogMedia.id));
  const mediaOf = new Map<string, CatalogMediaResponseDto[]>();
  for (const row of rows) {
    const ownerId = row.catalogItemId ?? row.catalogModifierId ?? '';
    mediaOf.set(ownerId, [...(mediaOf.get(ownerId) ?? []), toMedia(row)]);
  }
  return mediaOf;
};

export const loadExcludedModifierIds = async (
  db: Db,
  catalogItemIds: string[],
): Promise<Map<string, string[]>> => {
  const rows =
    catalogItemIds.length > 0
      ? await db
          .select({
            catalogItemId: catalogItemExcludedModifier.catalogItemId,
            catalogModifierId: catalogItemExcludedModifier.catalogModifierId,
          })
          .from(catalogItemExcludedModifier)
          .where(
            inArray(catalogItemExcludedModifier.catalogItemId, catalogItemIds),
          )
          .orderBy(asc(catalogItemExcludedModifier.catalogModifierId))
      : [];
  const idsOf = new Map<string, string[]>();
  for (const { catalogItemId, catalogModifierId } of rows)
    idsOf.set(catalogItemId, [
      ...(idsOf.get(catalogItemId) ?? []),
      catalogModifierId,
    ]);
  return idsOf;
};

export const loadModifierRules = async (
  db: Db,
  catalogModifierIds: string[],
): Promise<ModifierRules> =>
  toModifierRules(
    catalogModifierIds.length > 0
      ? await db
          .select({
            catalogModifierId: catalogModifierRule.catalogModifierId,
            otherCatalogModifierId: catalogModifierRule.otherCatalogModifierId,
            kind: catalogModifierRule.kind,
          })
          .from(catalogModifierRule)
          .where(
            inArray(catalogModifierRule.catalogModifierId, catalogModifierIds),
          )
      : [],
  );

// 本店分類設定列（工作站）以目錄分類 id 為鍵
export const loadSectionSettings = async (
  db: Select,
  organizationId: string,
) => {
  const rows = await db
    .select({
      catalogSectionId: menuSection.catalogSectionId,
      kitchenStationId: menuSection.kitchenStationId,
    })
    .from(menuSection)
    .innerJoin(menu, eq(menu.id, menuSection.menuId))
    .where(eq(menu.organizationId, organizationId));
  return new Map(
    rows.map(({ catalogSectionId, ...settings }) => [
      catalogSectionId,
      settings,
    ]),
  );
};

// 從目錄分類往上找第一個有值的本店設定（品項自己的設定由呼叫端先看）
export const sectionSetting = <Setting>(
  parentSectionIdOf: Map<string, string | null>,
  settingOf: (catalogSectionId: string) => Setting | null | undefined,
  sectionId: string | null,
  accept: (setting: Setting) => boolean = () => true,
): Setting | undefined => {
  const seen = new Set<string>();
  for (
    let id = sectionId;
    id && !seen.has(id);
    id = parentSectionIdOf.get(id) ?? null
  ) {
    seen.add(id);
    const setting = settingOf(id);
    if (setting !== null && setting !== undefined && accept(setting))
      return setting;
  }
  return undefined;
};

// 訂單快照與點餐菜單的選項 id 是目錄 id；供應狀態、庫存與食譜掛在本店覆寫列上，
// 以 (本店 menu_id, catalog_modifier_id) 換成覆寫列 id。沒有覆寫列的目錄選項不在結果裡
export const loadStoreModifierIds = async (
  db: Select,
  organizationId: string,
  catalogModifierIds: Iterable<string>,
): Promise<Map<string, string>> => {
  const ids = [...new Set(catalogModifierIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      catalogModifierId: modifier.catalogModifierId,
      id: modifier.id,
    })
    .from(modifier)
    .innerJoin(menu, eq(menu.id, modifier.menuId))
    .where(
      and(
        eq(menu.organizationId, organizationId),
        inArray(modifier.catalogModifierId, ids),
      ),
    );
  return new Map(
    rows.map(({ catalogModifierId, id }) => [catalogModifierId, id]),
  );
};

export const ownedByStore = (
  column:
    | typeof catalogSection.ownerOrganizationId
    | typeof catalogItem.ownerOrganizationId
    | typeof catalogModifierGroup.ownerOrganizationId,
  organizationId: string,
) => or(isNull(column), eq(column, organizationId));
