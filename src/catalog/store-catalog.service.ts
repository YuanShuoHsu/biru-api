import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import {
  buildFilterCondition,
  buildLocalizedTextFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  orderByDirection,
  type NullsAs,
} from '../common/utils/data-grid-sort.js';
import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import { getOrganizationCurrency } from '../common/utils/organizations.js';
import {
  catalogItem,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
  type CatalogItem,
  type CatalogModifier,
  type CatalogSection,
} from '../db/schema/catalog.js';
import type { LocalizedText } from '../db/schema/enums.js';
import {
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
  type ItemAvailability,
  type MenuSection,
  type Modifier,
  type Offer,
} from '../db/schema/menus.js';
import { orderModeEnum } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  withImageRefs,
  withoutImage,
  type WithImageRef,
} from '../images/image-url.js';
import {
  recipeLabelsOf,
  UNDERIVABLE_LABELS,
  type RecipeLabels,
} from '../inventory/recipe-labels.js';
import {
  isSectionHidden,
  loadHiddenSectionIds,
  loadSectionParents,
  ownedByStore,
} from '../menus/store-catalog-reads.js';

import { notFoundError } from './catalog-errors.js';
import {
  STORE_CATALOG_ITEM_BOOLEAN_FILTER_FIELDS,
  STORE_CATALOG_ITEM_DATE_FILTER_FIELDS,
  STORE_CATALOG_ITEM_ENUM_FILTER_FIELDS,
  STORE_CATALOG_ITEM_LOCALIZED_FIELDS,
  STORE_CATALOG_ITEM_NUMBER_FILTER_FIELDS,
  type StoreCatalogItemField,
  type StoreCatalogItemPaginationQueryDto,
} from './dto/store-catalog-item-pagination-query.dto.js';

const SORT_NULLS: Partial<Record<StoreCatalogItemField, NullsAs>> = {
  description: 'last',
  catalogSectionName: 'last',
  suggestedPrice: 'last',
  price: 'last',
  availability: 'last',
};

export type StoreCatalogItem = WithImageRef<CatalogItem> & {
  catalogSectionName: LocalizedText | null;
  catalogSectionHidden: boolean;
  listing: {
    menuItemId: string;
    listed: boolean;
    offer: (Offer & { priceCurrency: string }) | null;
    labels: RecipeLabels;
  } | null;
};

export type CatalogItemListing = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  menuId: string;
  menuItemId: string;
  listed: boolean;
  offer: (Offer & { priceCurrency: string }) | null;
};

export type StoreCatalogSection = WithImageRef<CatalogSection> & {
  hiddenByParent: boolean;
  settings: Pick<MenuSection, 'hidden' | 'kitchenStationId'>;
};

export type StoreCatalogModifier = WithImageRef<CatalogModifier> & {
  catalogModifierGroupName: LocalizedText;
  ownerOrganizationId: string | null;
  priceCurrency: string;
  settings: Pick<
    Modifier,
    | 'autoSoldOut'
    | 'availableModes'
    | 'dailyLimit'
    | 'eligibleQuantity'
    | 'inventoryLevel'
    | 'priceAdjustment'
  > & { availability: ItemAvailability };
};

@Injectable()
export class StoreCatalogService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private async hiddenSectionIds(organizationId: string) {
    const [storeMenu] = await this.db
      .select({ id: menu.id })
      .from(menu)
      .where(eq(menu.organizationId, organizationId));

    return storeMenu
      ? loadHiddenSectionIds(this.db, storeMenu.id)
      : new Set<string>();
  }

  private async firstOffers(
    menuItemIds: string[],
  ): Promise<Map<string, Offer>> {
    const offers = menuItemIds.length
      ? await this.db
          .select()
          .from(offer)
          .where(inArray(offer.menuItemId, menuItemIds))
          .orderBy(asc(offer.createdAt), asc(offer.id))
      : [];
    const offerByMenuItemId = new Map<string, Offer>();
    for (const row of offers)
      if (row.menuItemId && !offerByMenuItemId.has(row.menuItemId))
        offerByMenuItemId.set(row.menuItemId, row);

    return offerByMenuItemId;
  }

  async items(
    organizationId: string,
    query: StoreCatalogItemPaginationQueryDto = {},
  ): Promise<{ data: StoreCatalogItem[]; total: number }> {
    const {
      limit = 10,
      offset = 0,
      catalogSectionId,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;

    const offerValue = (column: SQL): SQL =>
      sql`(select ${column} from ${offer} where ${offer.menuItemId} = ${menuItem.id} order by ${offer.createdAt} asc, ${offer.id} asc limit 1)`;
    const availability = offerValue(sql`${offer.availability}::text`);

    const localizedFields: Record<string, Column> = {
      name: catalogItem.name,
      description: catalogItem.description,
      catalogSectionName: catalogSection.name,
    };
    const fieldMap: Record<string, Column | SQL> = {
      suggestedPrice: catalogItem.suggestedPrice,
      price: offerValue(sql`${offer.price}::numeric`),
      availability,
      exclusive: sql`(${catalogItem.ownerOrganizationId} is not null)`,
      listed: sql`(${menuItem.id} is not null and ${availability} is distinct from 'Discontinued')`,
      discontinued: catalogItem.discontinued,
      createdAt: catalogItem.createdAt,
      updatedAt: catalogItem.updatedAt,
    };

    const lang = toLanguage(I18nContext.current()?.lang);
    const sortColumn =
      sortBy &&
      (localizedFields[sortBy]
        ? localizedTextSql(localizedFields[sortBy], lang)
        : fieldMap[sortBy]);
    const orderBy: SQL[] = sortColumn
      ? [
          orderByDirection(sortColumn, sortDirection, SORT_NULLS[sortBy!]),
          asc(catalogItem.id),
        ]
      : [
          orderByDirection(catalogItem.ownerOrganizationId, 'asc', 'lowest'),
          orderByDirection(catalogSection.sortOrder, 'asc', 'last'),
          asc(catalogSection.id),
          asc(catalogItem.sortOrder),
          asc(catalogItem.id),
        ];

    const where = and(
      or(
        isNull(catalogItem.ownerOrganizationId),
        eq(catalogItem.ownerOrganizationId, organizationId),
      ),
      catalogSectionId
        ? eq(catalogItem.catalogSectionId, catalogSectionId)
        : undefined,
      filterField && filterOperator && localizedFields[filterField]
        ? buildLocalizedTextFilterCondition(
            localizedFields[filterField],
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              [],
              STORE_CATALOG_ITEM_DATE_FILTER_FIELDS,
              STORE_CATALOG_ITEM_ENUM_FILTER_FIELDS,
              STORE_CATALOG_ITEM_NUMBER_FILTER_FIELDS,
              [],
              [],
              STORE_CATALOG_ITEM_BOOLEAN_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        enumFields: [
          ...STORE_CATALOG_ITEM_ENUM_FILTER_FIELDS,
          ...STORE_CATALOG_ITEM_BOOLEAN_FILTER_FIELDS,
        ],
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ...STORE_CATALOG_ITEM_LOCALIZED_FIELDS.map((field) =>
            buildLocalizedTextFilterCondition(
              localizedFields[field],
              'contains',
              value,
            ),
          ),
          ...STORE_CATALOG_ITEM_NUMBER_FILTER_FIELDS.map((field) =>
            ilike(sql`${fieldMap[field]}::text`, `%${escapeLike(value)}%`),
          ),
          ilike(localTimeText(catalogItem.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(catalogItem.updatedAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const sectionJoin = eq(catalogSection.id, catalogItem.catalogSectionId);
    const listingJoin = and(
      eq(menuItem.catalogItemId, catalogItem.id),
      inArray(
        menuItem.menuId,
        this.db
          .select({ id: menu.id })
          .from(menu)
          .where(eq(menu.organizationId, organizationId)),
      ),
    );

    const [rows, [{ total }], priceCurrency] = await Promise.all([
      this.db
        .select({
          ...withoutImage(getTableColumns(catalogItem)),
          catalogSectionName: catalogSection.name,
          menuItemId: menuItem.id,
        })
        .from(catalogItem)
        .leftJoin(catalogSection, sectionJoin)
        .leftJoin(menuItem, listingJoin)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(catalogItem)
        .leftJoin(catalogSection, sectionJoin)
        .leftJoin(menuItem, listingJoin)
        .where(where),
      getOrganizationCurrency(this.db, organizationId),
    ]);

    const menuItemIds = rows.flatMap(({ menuItemId }) =>
      menuItemId ? [menuItemId] : [],
    );
    const [
      data,
      parentSectionIdOf,
      hiddenSectionIds,
      offerByMenuItemId,
      labels,
    ] = await Promise.all([
      withImageRefs(this.db, catalogItem, rows),
      loadSectionParents(this.db, organizationId),
      this.hiddenSectionIds(organizationId),
      this.firstOffers(menuItemIds),
      recipeLabelsOf(this.db, organizationId, menuItemIds),
    ]);

    return {
      data: data.map(({ menuItemId, ...row }) => {
        const found = menuItemId ? offerByMenuItemId.get(menuItemId) : null;

        return {
          ...row,
          catalogSectionHidden: isSectionHidden(
            parentSectionIdOf,
            hiddenSectionIds,
            row.catalogSectionId,
          ),
          listing: menuItemId
            ? {
                menuItemId,
                listed: found?.availability !== 'Discontinued',
                offer: found ? { ...found, priceCurrency } : null,
                labels: labels.menuItems.get(menuItemId) ?? UNDERIVABLE_LABELS,
              }
            : null,
        };
      }),
      total,
    };
  }

  async sections(organizationId: string): Promise<StoreCatalogSection[]> {
    const rows = await this.db
      .select({
        ...withoutImage(getTableColumns(catalogSection)),
        hidden: menuSection.hidden,
        kitchenStationId: menuSection.kitchenStationId,
      })
      .from(catalogSection)
      .leftJoin(menu, eq(menu.organizationId, organizationId))
      .leftJoin(
        menuSection,
        and(
          eq(menuSection.menuId, menu.id),
          eq(menuSection.catalogSectionId, catalogSection.id),
        ),
      )
      .where(ownedByStore(catalogSection.ownerOrganizationId, organizationId))
      .orderBy(
        orderByDirection(catalogSection.ownerOrganizationId, 'asc', 'lowest'),
        asc(catalogSection.sortOrder),
        asc(catalogSection.id),
      );

    const parentSectionIdOf = new Map(
      rows.map(({ id, parentCatalogSectionId }) => [
        id,
        parentCatalogSectionId,
      ]),
    );
    const hiddenSectionIds = new Set(
      rows.flatMap(({ id, hidden }) => (hidden ? [id] : [])),
    );

    return (await withImageRefs(this.db, catalogSection, rows)).map(
      ({ hidden, kitchenStationId, ...row }) => ({
        ...row,
        hiddenByParent: isSectionHidden(
          parentSectionIdOf,
          hiddenSectionIds,
          row.parentCatalogSectionId,
        ),
        settings: {
          hidden: hidden ?? false,
          kitchenStationId,
        },
      }),
    );
  }

  async modifiers(organizationId: string): Promise<StoreCatalogModifier[]> {
    const [rows, priceCurrency] = await Promise.all([
      this.db
        .select({
          ...withoutImage(getTableColumns(catalogModifier)),
          catalogModifierGroupName: catalogModifierGroup.displayName,
          ownerOrganizationId: catalogModifierGroup.ownerOrganizationId,
          override: {
            autoSoldOut: modifier.autoSoldOut,
            availability: modifier.availability,
            availableModes: modifier.availableModes,
            dailyLimit: modifier.dailyLimit,
            eligibleQuantity: modifier.eligibleQuantity,
            inventoryLevel: modifier.inventoryLevel,
            priceAdjustment: modifier.priceAdjustment,
          },
        })
        .from(catalogModifier)
        .innerJoin(
          catalogModifierGroup,
          eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
        )
        .leftJoin(menu, eq(menu.organizationId, organizationId))
        .leftJoin(
          modifier,
          and(
            eq(modifier.menuId, menu.id),
            eq(modifier.catalogModifierId, catalogModifier.id),
          ),
        )
        .where(
          ownedByStore(
            catalogModifierGroup.ownerOrganizationId,
            organizationId,
          ),
        )
        .orderBy(
          orderByDirection(
            catalogModifierGroup.ownerOrganizationId,
            'asc',
            'lowest',
          ),
          asc(catalogModifierGroup.sortOrder),
          asc(catalogModifierGroup.id),
          asc(catalogModifier.sortOrder),
          asc(catalogModifier.id),
        ),
      getOrganizationCurrency(this.db, organizationId),
    ]);

    return (await withImageRefs(this.db, catalogModifier, rows)).map(
      ({ override, ...row }) => ({
        ...row,
        priceCurrency,
        settings: {
          autoSoldOut: override?.autoSoldOut ?? false,
          availability: override?.availability ?? 'InStock',
          availableModes: override?.availableModes ?? [
            ...orderModeEnum.enumValues,
          ],
          dailyLimit: override?.dailyLimit ?? null,
          eligibleQuantity: override?.eligibleQuantity ?? null,
          inventoryLevel: override?.inventoryLevel ?? null,
          priceAdjustment: override?.priceAdjustment ?? null,
        },
      }),
    );
  }

  async listings(catalogItemId: string): Promise<CatalogItemListing[]> {
    const [item] = await this.db
      .select({ id: catalogItem.id })
      .from(catalogItem)
      .where(eq(catalogItem.id, catalogItemId));
    if (!item) throw notFoundError('catalogItemNotFound');

    const rows = await this.db
      .select({
        organizationId: organization.id,
        organizationSlug: organization.slug,
        organizationName: organization.name,
        currency: organization.currency,
        menuId: menu.id,
        menuItemId: menuItem.id,
      })
      .from(menuItem)
      .innerJoin(menu, eq(menu.id, menuItem.menuId))
      .innerJoin(organization, eq(organization.id, menu.organizationId))
      .where(eq(menuItem.catalogItemId, catalogItemId))
      .orderBy(asc(organization.name), asc(organization.id), asc(menuItem.id));

    const offerByMenuItemId = await this.firstOffers(
      rows.map(({ menuItemId }) => menuItemId),
    );

    return rows.map(({ currency, ...row }) => {
      const found = offerByMenuItemId.get(row.menuItemId);

      return {
        ...row,
        listed: found?.availability !== 'Discontinued',
        offer: found ? { ...found, priceCurrency: currency } : null,
      };
    });
  }
}
