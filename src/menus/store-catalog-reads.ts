import { and, asc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import {
  catalogItem,
  catalogItemAddOn,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierRule,
  catalogSection,
  type CatalogModifier,
  type CatalogModifierGroup,
} from '../db/schema/catalog.js';
import {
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
import { imageRefQuery, type WithImageRef } from '../images/image-url.js';

import { toModifierRules, type ModifierRules } from './modifier-rules.js';

type Db = Pick<DrizzleDB, 'query' | 'select'>;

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
  priceAdjustment: override?.priceAdjustment ?? catalogRow.priceAdjustment,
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
): Row =>
  row.price === null
    ? {
        ...row,
        price: catalogRow.suggestedPrice,
        priceSpecification:
          row.priceSpecification ?? catalogRow.priceSpecification,
      }
    : row;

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
    .where(
      and(eq(modifier.menuId, menuId), isNotNull(modifier.catalogModifierId)),
    );
  return new Map(
    rows.flatMap((row) =>
      row.catalogModifierId ? [[row.catalogModifierId, row] as const] : [],
    ),
  );
};

export const loadHiddenSectionIds = async (
  db: Db,
  menuId: string,
): Promise<Set<string>> => {
  const rows = await db
    .select({ catalogSectionId: menuSection.catalogSectionId })
    .from(menuSection)
    .where(and(eq(menuSection.menuId, menuId), eq(menuSection.hidden, true)));
  return new Set(
    rows.flatMap(({ catalogSectionId }) =>
      catalogSectionId ? [catalogSectionId] : [],
    ),
  );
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
  db: Db,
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
    where: and(eq(menuItem.menuId, menuId), isNotNull(menuItem.catalogItemId)),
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
                ...imageRefQuery,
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
    modifiers: WithImageRef<CatalogModifier>[];
  };
};

export const loadAddOns = (db: Db, catalogItemIds: string[]) =>
  catalogItemIds.length > 0
    ? db.query.catalogItemAddOn.findMany({
        where: inArray(catalogItemAddOn.catalogItemId, catalogItemIds),
        orderBy: [asc(catalogItemAddOn.sortOrder), asc(catalogItemAddOn.id)],
      })
    : Promise.resolve([]);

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

export const ownedByStore = (
  column:
    | typeof catalogSection.ownerOrganizationId
    | typeof catalogItem.ownerOrganizationId,
  organizationId: string,
) => or(isNull(column), eq(column, organizationId));
