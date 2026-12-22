import { Inject, Injectable } from '@nestjs/common';

import {
  Column,
  SQL,
  and,
  asc,
  count,
  eq,
  getTableColumns,
  ilike,
  is,
  or,
  sql,
} from 'drizzle-orm';
import { alias, type PgSelect } from 'drizzle-orm/pg-core';
import { v4 as uuidv4 } from 'uuid';
import { I18nContext } from 'nestjs-i18n';

import {
  conflictError as catalogConflictError,
  notFoundError as catalogNotFoundError,
} from '../catalog/catalog-errors.js';
import { SERVING_TEMPERATURE_OF_LEVEL } from '../common/constants/serving-temperature.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { toLanguage } from '../common/utils/language.js';
import {
  isSameLocalizedText,
  localizedTextSql,
} from '../common/utils/localized-text.js';
import { getOrganizationCurrency } from '../common/utils/organizations.js';
import type { LocalizedText } from '../db/schema/enums.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import { recipe } from '../db/schema/inventory.js';
import type {
  ItemAvailability,
  Menu,
  MenuItem,
  MenuItemAddOn,
  MenuItemModifierGroup,
  MenuSection,
  Modifier,
  ModifierGroup,
  Offer,
  QuantitativeValue,
} from '../db/schema/menus.js';
import {
  menu,
  menuItem,
  menuItemAddOn,
  menuItemModifierGroup,
  menuSection,
  modifier,
  modifierGroup,
  offer,
} from '../db/schema/menus.js';
import { kitchenStation } from '../db/schema/kitchen-stations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import {
  imageRefQuery,
  withImageRefs,
  withoutImage,
  type WithImageRef,
} from '../images/image-url.js';
import { bindRecipeByMenuItemName } from '../inventory/recipe-menu-item-binding.js';
import { keepAutoSoldOut } from '../inventory/menu-stock.service.js';
import {
  dailyLimitChanges,
  mergeInventoryLevel,
  stockChanges,
} from '../inventory/offer-daily-limit.js';
import { RecipesService } from '../inventory/recipes.service.js';

import {
  buildArrayOverlapCondition,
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

import {
  ADD_ON_DATE_FILTER_FIELDS,
  ADD_ON_STRING_FILTER_FIELDS,
  type AddOnPaginationQueryDto,
} from './dto/add-on-pagination-query.dto.js';
import type {
  CreateListingOfferDto,
  PriceSpecificationDto,
} from './dto/create-offer.dto.js';
import {
  MODIFIER_GROUP_DATE_FILTER_FIELDS,
  MODIFIER_GROUP_NUMBER_FILTER_FIELDS,
  MODIFIER_GROUP_STRING_FILTER_FIELDS,
  type ModifierGroupPaginationQueryDto,
} from './dto/modifier-group-pagination-query.dto.js';
import {
  MODIFIER_ARRAY_ENUM_FILTER_FIELDS,
  MODIFIER_DATE_FILTER_FIELDS,
  MODIFIER_ENUM_FILTER_FIELDS,
  MODIFIER_NUMBER_FILTER_FIELDS,
  MODIFIER_QUICK_FILTER_ENUM_FIELDS,
  MODIFIER_STRING_FILTER_FIELDS,
  type ModifierPaginationQueryDto,
} from './dto/modifier-pagination-query.dto.js';
import type { UpdateMenuItemDto } from './dto/update-menu-item.dto.js';
import type { UpdateMenuDto } from './dto/update-menu.dto.js';
import type {
  UpdateModifierAvailabilityDto,
  UpdateOfferAvailabilityDto,
} from './dto/update-offer-availability.dto.js';
import type { UpdateOfferDto } from './dto/update-offer.dto.js';
import type {
  CreateMenuItemListingDto,
  UpdateCatalogModifierSettingsDto,
  UpdateCatalogSectionSettingsDto,
} from './dto/store-listing.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './menu-errors.js';
import { ownedByStore } from './store-catalog-reads.js';
import { ensureStoreModifier } from './store-modifier-override.js';

const assertKeepsListing = (
  current: ItemAvailability | null,
  next: ItemAvailability | undefined,
) => {
  if (
    next !== undefined &&
    current !== next &&
    (current === 'Discontinued' || next === 'Discontinued')
  )
    throw accessForbiddenError();
};

export const assertPromoDateRange = (
  priceSpecification: PriceSpecificationDto | null | undefined,
) => {
  const { validFrom, validThrough } = priceSpecification ?? {};
  if (validFrom && validThrough && validFrom > validThrough)
    throw badRequestError('promoDateRangeInvalid');
};

export const validateSelectionCounts = (
  minSelectionCount: number,
  maxSelectionCount: number | null,
): void => {
  if (maxSelectionCount !== null && maxSelectionCount < minSelectionCount) {
    throw badRequestError('selectionCountInvalid');
  }
};

const MODIFIER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  priceAdjustment: 'last',
  availability: 'last',
};

type RecipeSummary = {
  id: string;
  name: LocalizedText;
  recipeYield: number;
};

type OfferWithCurrency = Offer & { priceCurrency: string };

type ModifierWithCurrency = Modifier & { priceCurrency: string };

type MenuItemWithRecipe = MenuItem & {
  offer: OfferWithCurrency | null;
  recipe: (RecipeSummary & { cost?: number | null }) | null;
};

type DrinkOptions = Pick<
  MenuItem,
  | 'servingTemperatures'
  | 'recommendedServingTemperatureLevel'
  | 'sweetness'
  | 'fixedSweetnessLevel'
  | 'recommendedSweetnessLevel'
>;

export const DRINK_OPTION_FIELDS = [
  'servingTemperatures',
  'recommendedServingTemperatureLevel',
  'sweetness',
  'fixedSweetnessLevel',
  'recommendedSweetnessLevel',
] as const satisfies readonly (keyof DrinkOptions)[];

const literalDefault = <T>(value: T | SQL | undefined): T => {
  if (value === undefined || is(value, SQL))
    throw new Error('Expected a literal column default');

  return value;
};

export const NEW_MENU_ITEM_DRINK_OPTIONS: DrinkOptions = {
  servingTemperatures: literalDefault(menuItem.servingTemperatures.default),
  recommendedServingTemperatureLevel: null,
  sweetness: literalDefault(menuItem.sweetness.default),
  fixedSweetnessLevel: null,
  recommendedSweetnessLevel: null,
};

export const resolveDrinkOptions = (
  current: DrinkOptions,
  data: UpdateMenuItemDto,
): Omit<DrinkOptions, 'servingTemperatures' | 'sweetness'> => {
  const next = <K extends keyof DrinkOptions>(field: K): DrinkOptions[K] =>
    data[field] === undefined
      ? current[field]
      : (data[field] as DrinkOptions[K]);

  const sweetness = next('sweetness');
  const servingTemperatures = next('servingTemperatures');
  const temperatureLevel = next('recommendedServingTemperatureLevel');
  const fixedSweetnessLevel =
    sweetness === 'Fixed' ? next('fixedSweetnessLevel') : null;
  if (sweetness === 'Fixed' && !fixedSweetnessLevel)
    throw badRequestError('fixedSweetnessLevelRequired');

  return {
    recommendedServingTemperatureLevel:
      temperatureLevel &&
      servingTemperatures.includes(
        SERVING_TEMPERATURE_OF_LEVEL[temperatureLevel],
      )
        ? temperatureLevel
        : null,
    fixedSweetnessLevel,
    recommendedSweetnessLevel:
      sweetness === 'Adjustable' ? next('recommendedSweetnessLevel') : null,
  };
};

const withCurrency = (
  row: Offer | null | undefined,
  priceCurrency: string,
): OfferWithCurrency | null => (row ? { ...row, priceCurrency } : null);

@Injectable()
export class MenusService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly recipesService: RecipesService,
    private readonly imageStorage: ImageStorageService,
  ) {}

  private async recipeWithCost(
    found: RecipeSummary | null | undefined,
    canReadPurchasing = true,
  ): Promise<(RecipeSummary & { cost?: number | null }) | null> {
    if (!found) return null;
    if (!canReadPurchasing) return found;

    const costs = await this.recipesService.costsOf([found.id]);

    return { ...found, cost: costs.get(found.id) ?? null };
  }

  // ── Menu ──────────────────────────────────────────────────────────

  async menus(organizationId: string): Promise<WithImageRef<Menu>[]> {
    return this.db.query.menu.findMany({
      ...imageRefQuery,
      where: eq(menu.organizationId, organizationId),
    });
  }

  async menu(where: { id: string }): Promise<Menu | null> {
    const result = await this.db.query.menu.findFirst({
      where: eq(menu.id, where.id),
    });

    return result || null;
  }

  async updateMenu(params: {
    where: { id: string };
    data: UpdateMenuDto;
  }): Promise<Menu> {
    const [updated] = await this.db
      .update(menu)
      .set({
        ...params.data,
        image: await this.imageStorage.store('menu', params.data.image),
        updatedAt: new Date(),
      })
      .where(eq(menu.id, params.where.id))
      .returning();
    if (!updated) throw notFoundError('menuNotFound');

    return updated;
  }

  private async validateKitchenStation(
    tx: Pick<DrizzleDB, 'select'>,
    menuId: string,
    kitchenStationId?: string | null,
  ): Promise<void> {
    if (!kitchenStationId) return;

    const [found] = await tx
      .select({ id: kitchenStation.id })
      .from(kitchenStation)
      .innerJoin(menu, eq(menu.organizationId, kitchenStation.organizationId))
      .where(and(eq(menu.id, menuId), eq(kitchenStation.id, kitchenStationId)))
      .for('key share', { of: kitchenStation });
    if (!found) throw notFoundError('kitchenStationNotFound');
  }

  // ── MenuItem ──────────────────────────────────────────────────────

  async menuItem(
    where: { id: string },
    organizationId: string,
    canReadPurchasing = true,
  ): Promise<MenuItemWithRecipe | null> {
    const [result, existingOffers, recipes, priceCurrency] = await Promise.all([
      this.db.query.menuItem.findFirst({
        where: eq(menuItem.id, where.id),
      }),
      this.db
        .select()
        .from(offer)
        .where(eq(offer.menuItemId, where.id))
        .orderBy(asc(offer.createdAt), asc(offer.id))
        .limit(1),
      this.db
        .select({
          id: recipe.id,
          name: recipe.name,
          recipeYield: recipe.recipeYield,
        })
        .from(recipe)
        .where(eq(recipe.menuItemId, where.id))
        .limit(1),
      getOrganizationCurrency(this.db, organizationId),
    ]);
    if (!result) return null;

    return {
      ...result,
      offer: withCurrency(existingOffers[0], priceCurrency),
      recipe: await this.recipeWithCost(recipes[0], canReadPurchasing),
    };
  }

  async updateMenuItem(params: {
    where: { id: string };
    organizationId: string;
    data: Omit<UpdateMenuItemDto, 'offer'> & {
      offer?: CreateListingOfferDto;
    };
  }): Promise<MenuItemWithRecipe> {
    const { offer: offerData, ...itemData } = params.data;
    assertPromoDateRange(offerData?.priceSpecification);

    const touchesDrinkOptions = DRINK_OPTION_FIELDS.some(
      (field) => itemData[field] !== undefined,
    );

    const image = await this.imageStorage.store('menuItem', itemData.image);

    const result = await this.db.transaction(async (tx) => {
      if (itemData.kitchenStationId) {
        const [current] = await tx
          .select({ menuId: menuItem.menuId })
          .from(menuItem)
          .where(eq(menuItem.id, params.where.id));
        if (!current) throw notFoundError('menuItemNotFound');
        await this.validateKitchenStation(
          tx,
          current.menuId,
          itemData.kitchenStationId,
        );
      }

      const [previous] =
        itemData.name || touchesDrinkOptions
          ? await tx
              .select({
                name: menuItem.name,
                servingTemperatures: menuItem.servingTemperatures,
                recommendedServingTemperatureLevel:
                  menuItem.recommendedServingTemperatureLevel,
                sweetness: menuItem.sweetness,
                fixedSweetnessLevel: menuItem.fixedSweetnessLevel,
                recommendedSweetnessLevel: menuItem.recommendedSweetnessLevel,
              })
              .from(menuItem)
              .where(eq(menuItem.id, params.where.id))
              .for('update')
          : [];

      const [[updated], existingOffers] = await Promise.all([
        tx
          .update(menuItem)
          .set({
            ...itemData,
            image,
            ...(touchesDrinkOptions &&
              previous &&
              resolveDrinkOptions(previous, itemData)),
            updatedAt: new Date(),
          })
          .where(eq(menuItem.id, params.where.id))
          .returning(),
        tx
          .select()
          .from(offer)
          .where(eq(offer.menuItemId, params.where.id))
          .orderBy(asc(offer.createdAt), asc(offer.id))
          .limit(1),
      ]);
      if (!updated) throw notFoundError('menuItemNotFound');

      const { name } = itemData;
      const renamed =
        !!name && !!previous?.name && !isSameLocalizedText(previous.name, name);

      if (renamed) {
        await tx
          .update(recipe)
          .set({ name, updatedAt: new Date() })
          .where(eq(recipe.menuItemId, updated.id));

        if (updated.menuId) {
          const [row] = await tx
            .select({ organizationId: menu.organizationId })
            .from(menu)
            .where(eq(menu.id, updated.menuId));

          if (row)
            await bindRecipeByMenuItemName(tx, {
              menuItemId: updated.id,
              name,
              organizationId: row.organizationId,
            });
        }
      }

      const [boundRecipe] = await tx
        .select({
          id: recipe.id,
          name: recipe.name,
          recipeYield: recipe.recipeYield,
        })
        .from(recipe)
        .where(eq(recipe.menuItemId, updated.id))
        .limit(1);

      if (!offerData)
        return {
          ...updated,
          offer: existingOffers[0] ?? null,
          recipe: boundRecipe ?? null,
        };

      const existingOffer = existingOffers[0];
      let resultOffer: Offer;

      if (existingOffer) {
        const [updatedOffer] = await tx
          .update(offer)
          .set({
            ...offerData,
            ...keepAutoSoldOut(offerData.availability, offer),
            ...(await stockChanges(
              tx,
              params.organizationId,
              existingOffer.id,
              offerData,
            )),
            updatedAt: new Date(),
          })
          .where(eq(offer.id, existingOffer.id))
          .returning();
        resultOffer = updatedOffer;
      } else {
        const [createdOffer] = await tx
          .insert(offer)
          .values({
            id: uuidv4(),
            menuItemId: params.where.id,
            ...offerData,
            ...(await stockChanges(
              tx,
              params.organizationId,
              undefined,
              offerData,
            )),
          })
          .returning();
        resultOffer = createdOffer;
      }

      return { ...updated, offer: resultOffer, recipe: boundRecipe ?? null };
    });

    const [priceCurrency, recipeResult] = await Promise.all([
      getOrganizationCurrency(this.db, params.organizationId),
      this.recipeWithCost(result.recipe),
    ]);

    return {
      ...result,
      offer: withCurrency(result.offer, priceCurrency),
      recipe: recipeResult,
    };
  }

  async deleteMenuItem(where: {
    id: string;
  }): Promise<MenuItem & { offer: OfferWithCurrency | null }> {
    const [deleted] = await this.db
      .delete(menuItem)
      .where(eq(menuItem.id, where.id))
      .returning();
    if (!deleted) throw notFoundError('menuItemNotFound');

    return { ...deleted, offer: null };
  }

  // ── Offer ─────────────────────────────────────────────────────────

  async menuItemOffers(
    menuItemId: string,
    organizationId: string,
  ): Promise<OfferWithCurrency[]> {
    const [rows, priceCurrency] = await Promise.all([
      this.db
        .select()
        .from(offer)
        .where(eq(offer.menuItemId, menuItemId))
        .orderBy(asc(offer.createdAt), asc(offer.id)),
      getOrganizationCurrency(this.db, organizationId),
    ]);

    return rows.map((row) => ({ ...row, priceCurrency }));
  }

  async updateOffer(params: {
    where: { id: string };
    organizationId: string;
    data: UpdateOfferDto;
  }): Promise<OfferWithCurrency> {
    assertPromoDateRange(params.data.priceSpecification);
    const [updated] = await this.db.transaction(async (tx) =>
      tx
        .update(offer)
        .set({
          ...params.data,
          ...keepAutoSoldOut(params.data.availability, offer),
          ...(await stockChanges(
            tx,
            params.organizationId,
            params.where.id,
            params.data,
          )),
          updatedAt: new Date(),
        })
        .where(eq(offer.id, params.where.id))
        .returning(),
    );
    if (!updated) throw notFoundError('offerNotFound');

    return {
      ...updated,
      priceCurrency: await getOrganizationCurrency(
        this.db,
        params.organizationId,
      ),
    };
  }

  private async stockAvailabilityChanges(
    tx: Pick<DrizzleDB, 'select' | 'update'>,
    kind: 'modifier' | 'offer',
    params: {
      where: { id: string };
      organizationId: string;
      data: UpdateOfferAvailabilityDto;
      canUpdateMenu: boolean;
    },
  ) {
    const table = kind === 'offer' ? offer : modifier;
    const { dailyLimit, eligibleQuantity, inventoryLevel, ...availability } =
      params.data;

    let nextInventoryLevel: QuantitativeValue | null | undefined;
    if (inventoryLevel || !params.canUpdateMenu) {
      const [current] = await tx
        .select({
          availability: table.availability,
          dailyLimit: table.dailyLimit,
          eligibleQuantity: table.eligibleQuantity,
          inventoryLevel: table.inventoryLevel,
        })
        .from(table)
        .where(eq(table.id, params.where.id))
        .for('update');
      if (!current) throw notFoundError(`${kind}NotFound`);
      if (!params.canUpdateMenu) {
        assertKeepsListing(current.availability, availability.availability);
        if (dailyLimit !== undefined && dailyLimit !== current.dailyLimit)
          throw accessForbiddenError();
        if (
          eligibleQuantity !== undefined &&
          (eligibleQuantity?.maxValue ?? null) !==
            (current.eligibleQuantity?.maxValue ?? null)
        )
          throw accessForbiddenError();
        if (current.availability === 'Discontinued' && inventoryLevel)
          throw accessForbiddenError();
      }

      if (inventoryLevel)
        // 單位屬菜單定義，itemAvailability 權限改不得，因此併回既有值而非整包覆寫
        nextInventoryLevel = mergeInventoryLevel(
          current.inventoryLevel,
          inventoryLevel,
        );
    }

    return {
      ...availability,
      ...keepAutoSoldOut(availability.availability, table),
      ...(nextInventoryLevel !== undefined && {
        inventoryLevel: nextInventoryLevel,
      }),
      ...(eligibleQuantity !== undefined && { eligibleQuantity }),
      ...(await dailyLimitChanges(
        tx,
        params.organizationId,
        params.where.id,
        { dailyLimit, eligibleQuantity, inventoryLevel: nextInventoryLevel },
        kind,
      )),
      updatedAt: new Date(),
    };
  }

  async updateOfferAvailability(params: {
    where: { id: string };
    organizationId: string;
    data: UpdateOfferAvailabilityDto;
    canUpdateMenu: boolean;
  }): Promise<OfferWithCurrency> {
    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(offer)
        .set(await this.stockAvailabilityChanges(tx, 'offer', params))
        .where(eq(offer.id, params.where.id))
        .returning();

      return row;
    });
    if (!updated) throw notFoundError('offerNotFound');

    return {
      ...updated,
      priceCurrency: await getOrganizationCurrency(
        this.db,
        params.organizationId,
      ),
    };
  }

  // ── MenuItemAddOn ─────────────────────────────────────────────────

  private menuItemAddOnWithNames() {
    const addOnMenuItem = alias(menuItem, 'add_on_menu_item');
    const addOnMenuSection = alias(menuSection, 'add_on_menu_section');
    const addOnMenuItemSection = alias(menuSection, 'add_on_menu_item_section');
    const nameColumns = {
      addOnMenuItemName: addOnMenuItem.name,
      addOnMenuSectionName: addOnMenuSection.name,
      addOnMenuItemSectionId: addOnMenuItemSection.id,
      addOnMenuItemSectionName: addOnMenuItemSection.name,
    };
    // https://orm.drizzle.team/docs/dynamic-query-building
    const joinNames = <T extends PgSelect>(query: T) =>
      query
        .leftJoin(
          addOnMenuItem,
          eq(menuItemAddOn.addOnMenuItemId, addOnMenuItem.id),
        )
        .leftJoin(
          addOnMenuSection,
          eq(menuItemAddOn.addOnMenuSectionId, addOnMenuSection.id),
        )
        .leftJoin(
          addOnMenuItemSection,
          eq(addOnMenuItem.menuSectionId, addOnMenuItemSection.id),
        );

    return {
      addOnMenuItem,
      addOnMenuSection,
      addOnMenuItemSection,
      nameColumns,
      joinNames,
    };
  }

  async menuItemAddOns(
    menuItemId: string,
    query: AddOnPaginationQueryDto = {},
  ): Promise<{
    data: (MenuItemAddOn & {
      addOnMenuItemName: LocalizedText | null;
      addOnMenuSectionName: LocalizedText | null;
      addOnMenuItemSectionId: string | null;
      addOnMenuItemSectionName: LocalizedText | null;
    })[];
    total: number;
  }> {
    const {
      addOnMenuItem,
      addOnMenuSection,
      addOnMenuItemSection,
      nameColumns,
      joinNames,
    } = this.menuItemAddOnWithNames();

    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;

    const localizedFields: Record<string, Column | SQL> = {
      addOnMenuSectionName: sql`COALESCE(${addOnMenuSection.name}, ${addOnMenuItemSection.name})`,
      addOnMenuItemName: addOnMenuItem.name,
    };

    const addOnFieldMap: Record<string, SQL> = {
      createdAt: sql`${menuItemAddOn.createdAt}`,
      updatedAt: sql`${menuItemAddOn.updatedAt}`,
    };

    const filterCondition =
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
              addOnFieldMap,
              ADD_ON_STRING_FILTER_FIELDS,
              ADD_ON_DATE_FILTER_FIELDS,
            )
          : undefined;

    const orderBy: SQL[] =
      sortBy && localizedFields[sortBy]
        ? [
            orderByDirection(
              localizedTextSql(
                localizedFields[sortBy],
                toLanguage(I18nContext.current()?.lang),
              ),
              sortDirection,
              'last',
            ),
            asc(menuItemAddOn.id),
          ]
        : sortBy && addOnFieldMap[sortBy]
          ? [
              orderByDirection(addOnFieldMap[sortBy], sortDirection),
              asc(menuItemAddOn.id),
            ]
          : [asc(menuItemAddOn.sortOrder), asc(menuItemAddOn.id)];

    const where = and(
      eq(menuItemAddOn.menuItemId, menuItemId),
      filterCondition,
      quickFilterValue
        ? or(
            ...Object.values(localizedFields).map((column) =>
              buildLocalizedTextFilterCondition(
                column,
                'contains',
                quickFilterValue,
              ),
            ),
            ilike(
              localTimeText(menuItemAddOn.createdAt),
              `%${escapeLike(quickFilterValue)}%`,
            ),
            ilike(
              localTimeText(menuItemAddOn.updatedAt),
              `%${escapeLike(quickFilterValue)}%`,
            ),
          )
        : undefined,
    );

    const [data, [{ total }]] = await Promise.all([
      joinNames(
        this.db
          .select({
            ...getTableColumns(menuItemAddOn),
            ...nameColumns,
          })
          .from(menuItemAddOn)
          .$dynamic(),
      )
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      joinNames(
        this.db.select({ total: count() }).from(menuItemAddOn).$dynamic(),
      ).where(where),
    ]);

    return { data, total };
  }

  // ── ModifierGroup ─────────────────────────────────────────────────

  private modifierGroupListQuery(
    scope: SQL,
    {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    }: ModifierGroupPaginationQueryDto,
    columns: {
      id: Column;
      sortOrder: Column;
      createdAt: Column;
      updatedAt: Column;
    },
  ) {
    const fieldMap: Record<string, Column | SQL> = {
      minSelectionCount: modifierGroup.minSelectionCount,
      maxSelectionCount: modifierGroup.maxSelectionCount,
      createdAt: columns.createdAt,
      updatedAt: columns.updatedAt,
    };

    const filterCondition =
      filterField === 'displayName' && filterOperator
        ? buildLocalizedTextFilterCondition(
            modifierGroup.displayName,
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              MODIFIER_GROUP_STRING_FILTER_FIELDS,
              MODIFIER_GROUP_DATE_FILTER_FIELDS,
              [],
              MODIFIER_GROUP_NUMBER_FILTER_FIELDS,
            )
          : undefined;

    const orderBy: SQL[] =
      sortBy === 'displayName'
        ? [
            orderByDirection(
              localizedTextSql(
                modifierGroup.displayName,
                toLanguage(I18nContext.current()?.lang),
              ),
              sortDirection,
            ),
            asc(columns.id),
          ]
        : sortBy && fieldMap[sortBy]
          ? [
              orderByDirection(
                fieldMap[sortBy],
                sortDirection,
                sortBy === 'maxSelectionCount' ? 'highest' : undefined,
              ),
              asc(columns.id),
            ]
          : [asc(columns.sortOrder), asc(columns.id)];

    const where = and(
      scope,
      filterCondition,
      quickFilterValue
        ? or(
            buildLocalizedTextFilterCondition(
              modifierGroup.displayName,
              'contains',
              quickFilterValue,
            ),
            ilike(
              sql`${modifierGroup.minSelectionCount}::text`,
              `%${escapeLike(quickFilterValue)}%`,
            ),
            ilike(
              sql`${modifierGroup.maxSelectionCount}::text`,
              `%${escapeLike(quickFilterValue)}%`,
            ),
            ilike(
              localTimeText(columns.createdAt),
              `%${escapeLike(quickFilterValue)}%`,
            ),
            ilike(
              localTimeText(columns.updatedAt),
              `%${escapeLike(quickFilterValue)}%`,
            ),
          )
        : undefined,
    );

    return { limit, offset, where, orderBy };
  }

  async modifierGroups(
    menuId: string,
    query: ModifierGroupPaginationQueryDto = {},
  ): Promise<{ data: ModifierGroup[]; total: number }> {
    const { limit, offset, where, orderBy } = this.modifierGroupListQuery(
      eq(modifierGroup.menuId, menuId),
      query,
      modifierGroup,
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(modifierGroup)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(modifierGroup).where(where),
    ]);

    return { data, total };
  }

  async modifierGroup(where: { id: string }): Promise<ModifierGroup | null> {
    const result = await this.db.query.modifierGroup.findFirst({
      where: eq(modifierGroup.id, where.id),
    });

    return result || null;
  }

  // ── Modifier ──────────────────────────────────────────────────────

  async modifiers(
    modifierGroupId: string,
    organizationId: string,
    query: ModifierPaginationQueryDto = {},
  ): Promise<{ data: WithImageRef<ModifierWithCurrency>[]; total: number }> {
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
      priceAdjustment: modifier.priceAdjustment,
      availability: sql`${modifier.availability}::text`,
      availableModes: modifier.availableModes,
      createdAt: modifier.createdAt,
      updatedAt: modifier.updatedAt,
    };

    const filterCondition =
      filterField === 'displayName' && filterOperator
        ? buildLocalizedTextFilterCondition(
            modifier.displayName,
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              MODIFIER_STRING_FILTER_FIELDS,
              MODIFIER_DATE_FILTER_FIELDS,
              MODIFIER_ENUM_FILTER_FIELDS,
              MODIFIER_NUMBER_FILTER_FIELDS,
              [],
              MODIFIER_ARRAY_ENUM_FILTER_FIELDS,
            )
          : undefined;

    const orderBy: SQL[] =
      sortBy === 'displayName'
        ? [
            orderByDirection(
              localizedTextSql(
                modifier.displayName,
                toLanguage(I18nContext.current()?.lang),
              ),
              sortDirection,
            ),
            asc(modifier.id),
          ]
        : sortBy && fieldMap[sortBy]
          ? [
              orderByDirection(
                fieldMap[sortBy],
                sortDirection,
                MODIFIER_SORT_NULLS[sortBy],
              ),
              asc(modifier.id),
            ]
          : [asc(modifier.sortOrder), asc(modifier.id)];

    const where = and(
      eq(modifier.modifierGroupId, modifierGroupId),
      filterCondition,
      buildQuickFilterCondition({
        customConditions: {
          availableModes: (value) =>
            buildArrayOverlapCondition(modifier.availableModes, value),
        },
        enumFields: MODIFIER_QUICK_FILTER_ENUM_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          buildLocalizedTextFilterCondition(
            modifier.displayName,
            'contains',
            value,
          ),
          ilike(
            sql`${modifier.priceAdjustment}::text`,
            `%${escapeLike(value)}%`,
          ),
          ilike(localTimeText(modifier.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(modifier.updatedAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [data, [{ total }], priceCurrency] = await Promise.all([
      this.db
        .select(withoutImage(getTableColumns(modifier)))
        .from(modifier)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(modifier).where(where),
      getOrganizationCurrency(this.db, organizationId),
    ]);

    return {
      data: (await withImageRefs(this.db, modifier, data)).map((row) => ({
        ...row,
        priceCurrency,
      })),
      total,
    };
  }

  async modifier(
    where: { id: string },
    organizationId: string,
  ): Promise<ModifierWithCurrency> {
    const [found, priceCurrency] = await Promise.all([
      this.db.query.modifier.findFirst({ where: eq(modifier.id, where.id) }),
      getOrganizationCurrency(this.db, organizationId),
    ]);
    if (!found) throw notFoundError('modifierNotFound');

    return { ...found, priceCurrency };
  }

  async updateModifierAvailability(params: {
    where: { id: string };
    organizationId: string;
    data: UpdateModifierAvailabilityDto;
    canUpdateMenu: boolean;
  }): Promise<ModifierWithCurrency> {
    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(modifier)
        .set(await this.stockAvailabilityChanges(tx, 'modifier', params))
        .where(eq(modifier.id, params.where.id))
        .returning();

      return row;
    });
    if (!updated) throw notFoundError('modifierNotFound');

    return {
      ...updated,
      priceCurrency: await getOrganizationCurrency(
        this.db,
        params.organizationId,
      ),
    };
  }

  // ── MenuItemModifierGroup ─────────────────────────────────────────

  async menuItemModifierGroups(
    menuItemId: string,
    query: ModifierGroupPaginationQueryDto = {},
  ): Promise<{
    data: (MenuItemModifierGroup & { modifierGroup: ModifierGroup })[];
    total: number;
  }> {
    const { limit, offset, where, orderBy } = this.modifierGroupListQuery(
      eq(menuItemModifierGroup.menuItemId, menuItemId),
      query,
      menuItemModifierGroup,
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: menuItemModifierGroup.id,
          menuItemId: menuItemModifierGroup.menuItemId,
          modifierGroupId: menuItemModifierGroup.modifierGroupId,
          sortOrder: menuItemModifierGroup.sortOrder,
          createdAt: menuItemModifierGroup.createdAt,
          updatedAt: menuItemModifierGroup.updatedAt,
          modifierGroup: {
            id: modifierGroup.id,
            menuId: modifierGroup.menuId,
            displayName: modifierGroup.displayName,
            minSelectionCount: modifierGroup.minSelectionCount,
            maxSelectionCount: modifierGroup.maxSelectionCount,
            sortOrder: modifierGroup.sortOrder,
            createdAt: modifierGroup.createdAt,
            updatedAt: modifierGroup.updatedAt,
          },
        })
        .from(menuItemModifierGroup)
        .innerJoin(
          modifierGroup,
          eq(menuItemModifierGroup.modifierGroupId, modifierGroup.id),
        )
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(menuItemModifierGroup)
        .innerJoin(
          modifierGroup,
          eq(menuItemModifierGroup.modifierGroupId, modifierGroup.id),
        )
        .where(where),
    ]);

    return { data, total };
  }

  // ── Store listings ────────────────────────────────────────────────

  private async storeMenuId(
    tx: Pick<DrizzleDB, 'select'>,
    organizationId: string,
  ): Promise<string> {
    const [found] = await tx
      .select({ id: menu.id })
      .from(menu)
      .where(eq(menu.organizationId, organizationId));
    if (!found) throw notFoundError('menuNotFound');

    return found.id;
  }

  async createListing(
    organizationId: string,
    {
      catalogItemId,
      offer: offerData = {},
      ...listing
    }: CreateMenuItemListingDto,
  ): Promise<MenuItemWithRecipe> {
    assertPromoDateRange(offerData.priceSpecification);

    const result = await this.db.transaction(async (tx) => {
      const menuId = await this.storeMenuId(tx, organizationId);
      const [item] = await tx
        .select({
          name: catalogItem.name,
          discontinued: catalogItem.discontinued,
        })
        .from(catalogItem)
        .where(
          and(
            eq(catalogItem.id, catalogItemId),
            ownedByStore(catalogItem.ownerOrganizationId, organizationId),
          ),
        )
        .for('key share');
      if (!item) throw catalogNotFoundError('catalogItemNotFound');
      if (item.discontinued)
        throw catalogConflictError('catalogItemDiscontinued');
      await this.validateKitchenStation(tx, menuId, listing.kitchenStationId);

      const [created] = await tx
        .insert(menuItem)
        .values({ id: uuidv4(), menuId, catalogItemId, ...listing })
        .onConflictDoNothing({
          target: [menuItem.menuId, menuItem.catalogItemId],
        })
        .returning();
      if (!created) {
        const [listed] = await tx
          .select({ id: menuItem.id })
          .from(menuItem)
          .where(
            and(
              eq(menuItem.menuId, menuId),
              eq(menuItem.catalogItemId, catalogItemId),
            ),
          );
        throw conflictError('menuItemListed', { menuItemId: listed?.id });
      }

      const [createdOffer] = await tx
        .insert(offer)
        .values({
          id: uuidv4(),
          menuItemId: created.id,
          ...offerData,
          ...(await stockChanges(tx, organizationId, undefined, offerData)),
        })
        .returning();
      const boundRecipe = await bindRecipeByMenuItemName(tx, {
        menuItemId: created.id,
        name: item.name,
        organizationId,
      });

      return { ...created, offer: createdOffer, recipe: boundRecipe };
    });

    const [priceCurrency, recipeResult] = await Promise.all([
      getOrganizationCurrency(this.db, organizationId),
      this.recipeWithCost(result.recipe),
    ]);

    return {
      ...result,
      offer: withCurrency(result.offer, priceCurrency),
      recipe: recipeResult,
    };
  }

  async updateSectionSettings(
    organizationId: string,
    catalogSectionId: string,
    data: UpdateCatalogSectionSettingsDto,
  ): Promise<MenuSection> {
    return this.db.transaction(async (tx) => {
      const menuId = await this.storeMenuId(tx, organizationId);
      const [section] = await tx
        .select({ id: catalogSection.id })
        .from(catalogSection)
        .where(
          and(
            eq(catalogSection.id, catalogSectionId),
            ownedByStore(catalogSection.ownerOrganizationId, organizationId),
          ),
        )
        .for('key share');
      if (!section) throw catalogNotFoundError('catalogSectionNotFound');
      await this.validateKitchenStation(tx, menuId, data.kitchenStationId);

      const [current] = await tx
        .select({ id: menuSection.id })
        .from(menuSection)
        .where(
          and(
            eq(menuSection.menuId, menuId),
            eq(menuSection.catalogSectionId, catalogSectionId),
          ),
        )
        .for('update');

      const [saved] = current
        ? await tx
            .update(menuSection)
            .set({ ...data, updatedAt: new Date() })
            .where(eq(menuSection.id, current.id))
            .returning()
        : await tx
            .insert(menuSection)
            .values({ id: uuidv4(), menuId, catalogSectionId, ...data })
            .onConflictDoUpdate({
              target: [menuSection.menuId, menuSection.catalogSectionId],
              set: { ...data, updatedAt: new Date() },
            })
            .returning();

      return saved;
    });
  }

  async updateModifierSettings(
    organizationId: string,
    catalogModifierId: string,
    data: UpdateCatalogModifierSettingsDto,
  ): Promise<ModifierWithCurrency> {
    const updated = await this.db.transaction(async (tx) => {
      const id = await ensureStoreModifier(
        tx,
        organizationId,
        catalogModifierId,
      );
      if (!id) throw catalogNotFoundError('catalogModifierNotFound');

      const [row] = await tx
        .update(modifier)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(modifier.id, id))
        .returning();

      return row;
    });

    return {
      ...updated,
      priceCurrency: await getOrganizationCurrency(this.db, organizationId),
    };
  }

  async updateCatalogModifierAvailability(params: {
    organizationId: string;
    catalogModifierId: string;
    data: UpdateModifierAvailabilityDto;
    canUpdateMenu: boolean;
  }): Promise<ModifierWithCurrency> {
    const updated = await this.db.transaction(async (tx) => {
      const id = await ensureStoreModifier(
        tx,
        params.organizationId,
        params.catalogModifierId,
      );
      if (!id) throw catalogNotFoundError('catalogModifierNotFound');

      const [row] = await tx
        .update(modifier)
        .set(
          await this.stockAvailabilityChanges(tx, 'modifier', {
            where: { id },
            organizationId: params.organizationId,
            data: params.data,
            canUpdateMenu: params.canUpdateMenu,
          }),
        )
        .where(eq(modifier.id, id))
        .returning();

      return row;
    });

    return {
      ...updated,
      priceCurrency: await getOrganizationCurrency(
        this.db,
        params.organizationId,
      ),
    };
  }
}
