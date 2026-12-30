import { Inject, Injectable } from '@nestjs/common';

import { SQL, and, eq, getTableColumns, is } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

import {
  conflictError as catalogConflictError,
  notFoundError as catalogNotFoundError,
} from '../catalog/catalog-errors.js';
import { SERVING_TEMPERATURE_OF_LEVEL } from '../common/constants/serving-temperature.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { getOrganizationCurrency } from '../common/utils/organizations.js';
import type { LocalizedText } from '../db/schema/enums.js';
import {
  catalogItem,
  catalogSection,
  type CatalogItem,
} from '../db/schema/catalog.js';
import { recipe } from '../db/schema/inventory.js';
import type {
  ItemAvailability,
  Menu,
  MenuItem,
  MenuSection,
  Modifier,
  Offer,
  QuantitativeValue,
} from '../db/schema/menus.js';
import {
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
} from '../db/schema/menus.js';
import { kitchenStation } from '../db/schema/kitchen-stations.js';
import { deleteRetainingReferences } from '../deleted-records/set-null-references.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { bindRecipeByMenuItemName } from '../inventory/recipe-menu-item-binding.js';
import { keepAutoSoldOut } from '../inventory/menu-stock.service.js';
import {
  dailyLimitChanges,
  mergeInventoryLevel,
  stockChanges,
} from '../inventory/offer-daily-limit.js';
import { RecipesService } from '../inventory/recipes.service.js';

import { findStoreDiningRules, type StoreDiningRules } from './dining-rules.js';
import type { PriceSpecificationDto } from './dto/create-offer.dto.js';
import type { UpdateMenuItemListingDto } from './dto/update-menu-item-listing.dto.js';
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
import { listPrice } from './store-price.js';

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

export const assertPromoWithinPrice = (
  price: string | null | undefined,
  priceSpecification: Pick<PriceSpecificationDto, 'price'> | null | undefined,
) => {
  if (
    price != null &&
    priceSpecification &&
    Number(priceSpecification.price) > Number(price)
  )
    throw badRequestError('promoPriceAbovePrice');
};

export const validateSelectionCounts = (
  minSelectionCount: number,
  maxSelectionCount: number | null,
): void => {
  if (maxSelectionCount !== null && maxSelectionCount < minSelectionCount) {
    throw badRequestError('selectionCountInvalid');
  }
};

type RecipeSummary = {
  id: string;
  name: LocalizedText;
  recipeYield: number;
};

type MenuWithDiningRules = Menu & { diningRules: StoreDiningRules };

type OfferWithCurrency = Offer & { priceCurrency: string };

type ModifierWithCurrency = Modifier & { priceCurrency: string };

type MenuItemWithRecipe = MenuItem & {
  name: LocalizedText;
  offer: OfferWithCurrency | null;
  recipe: (RecipeSummary & { cost?: number | null }) | null;
};

type DrinkOptions = Pick<
  CatalogItem,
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
  servingTemperatures: literalDefault(catalogItem.servingTemperatures.default),
  recommendedServingTemperatureLevel: null,
  sweetness: literalDefault(catalogItem.sweetness.default),
  fixedSweetnessLevel: null,
  recommendedSweetnessLevel: null,
};

export const resolveDrinkOptions = (
  current: DrinkOptions,
  data: Partial<DrinkOptions>,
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

  private async withDiningRules(row: Menu): Promise<MenuWithDiningRules> {
    return {
      ...row,
      diningRules: await findStoreDiningRules(this.db, row),
    };
  }

  async menus(organizationId: string): Promise<MenuWithDiningRules[]> {
    const rows = await this.db.query.menu.findMany({
      where: eq(menu.organizationId, organizationId),
    });

    return Promise.all(rows.map((row) => this.withDiningRules(row)));
  }

  async menu(where: { id: string }): Promise<MenuWithDiningRules | null> {
    const result = await this.db.query.menu.findFirst({
      where: eq(menu.id, where.id),
    });

    return result ? this.withDiningRules(result) : null;
  }

  async updateMenu(params: {
    where: { id: string };
    data: UpdateMenuDto;
  }): Promise<MenuWithDiningRules> {
    const [updated] = await this.db
      .update(menu)
      .set({
        ...params.data,
        image: this.imageStorage.requireUploaded('menu', params.data.image),
        updatedAt: new Date(),
      })
      .where(eq(menu.id, params.where.id))
      .returning();
    if (!updated) throw notFoundError('menuNotFound');

    return this.withDiningRules(updated);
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

  private menuItemRow(tx: Pick<DrizzleDB, 'select'>, id: string) {
    return tx
      .select({ ...getTableColumns(menuItem), name: catalogItem.name })
      .from(menuItem)
      .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
      .where(eq(menuItem.id, id));
  }

  async menuItem(
    where: { id: string },
    organizationId: string,
    canReadPurchasing = true,
  ): Promise<MenuItemWithRecipe | null> {
    const [[result], [existingOffer], recipes, priceCurrency] =
      await Promise.all([
        this.menuItemRow(this.db, where.id),
        this.db.select().from(offer).where(eq(offer.menuItemId, where.id)),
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
      offer: withCurrency(existingOffer, priceCurrency),
      recipe: await this.recipeWithCost(recipes[0], canReadPurchasing),
    };
  }

  async updateMenuItem(params: {
    where: { id: string };
    organizationId: string;
    data: UpdateMenuItemListingDto;
  }): Promise<MenuItemWithRecipe> {
    const { offer: offerData, ...listing } = params.data;
    assertPromoDateRange(offerData?.priceSpecification);

    const result = await this.db.transaction(async (tx) => {
      const [current] = await this.menuItemRow(tx, params.where.id).for(
        'update',
        { of: menuItem },
      );
      if (!current) throw notFoundError('menuItemNotFound');
      await this.validateKitchenStation(
        tx,
        current.menuId,
        listing.kitchenStationId,
      );

      const [updated] = await tx
        .update(menuItem)
        .set({ ...listing, updatedAt: new Date() })
        .where(eq(menuItem.id, params.where.id))
        .returning();
      const [existingOffer] = await tx
        .select()
        .from(offer)
        .where(eq(offer.menuItemId, params.where.id));
      const [boundRecipe] = await tx
        .select({
          id: recipe.id,
          name: recipe.name,
          recipeYield: recipe.recipeYield,
        })
        .from(recipe)
        .where(eq(recipe.menuItemId, params.where.id))
        .limit(1);
      const saved = {
        ...updated,
        name: current.name,
        recipe: boundRecipe ?? null,
      };
      if (!offerData) return { ...saved, offer: existingOffer ?? null };

      const [savedOffer] = existingOffer
        ? await tx
            .update(offer)
            .set({ ...offerData, updatedAt: new Date() })
            .where(eq(offer.id, existingOffer.id))
            .returning()
        : await tx
            .insert(offer)
            .values({
              id: uuidv4(),
              menuItemId: params.where.id,
              ...offerData,
            })
            .returning();
      await this.assertOfferPromo(tx, savedOffer, offerData);

      return { ...saved, offer: savedOffer };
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

  async deleteMenuItem(where: { id: string }): Promise<MenuItemWithRecipe> {
    return this.db.transaction(async (tx) => {
      const [current] = await this.menuItemRow(tx, where.id).for('update', {
        of: menuItem,
      });
      if (!current) throw notFoundError('menuItemNotFound');
      await deleteRetainingReferences(tx, 'menu_item', where.id, () =>
        tx.delete(menuItem).where(eq(menuItem.id, where.id)),
      );

      return { ...current, offer: null, recipe: null };
    });
  }

  // ── Offer ─────────────────────────────────────────────────────────

  async menuItemOffers(
    menuItemId: string,
    organizationId: string,
  ): Promise<OfferWithCurrency[]> {
    const [rows, priceCurrency] = await Promise.all([
      this.db.select().from(offer).where(eq(offer.menuItemId, menuItemId)),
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
    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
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
        .returning();
      if (row) await this.assertOfferPromo(tx, row, params.data);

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

  private async assertOfferPromo(
    tx: Pick<DrizzleDB, 'select'>,
    saved: Pick<Offer, 'menuItemId' | 'price' | 'priceSpecification'>,
    changed: Partial<Pick<Offer, 'price' | 'priceSpecification'>>,
  ) {
    if (
      !saved.priceSpecification ||
      (changed.price === undefined && changed.priceSpecification === undefined)
    )
      return;

    // 本店沒定價時跟隨目錄建議售價
    const [listed] = await tx
      .select({ suggestedPrice: catalogItem.suggestedPrice })
      .from(menuItem)
      .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
      .where(eq(menuItem.id, saved.menuItemId));
    assertPromoWithinPrice(listPrice(saved, listed), saved.priceSpecification);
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
      await this.assertOfferPromo(tx, createdOffer, offerData);
      const boundRecipe = await bindRecipeByMenuItemName(tx, {
        menuItemId: created.id,
        name: item.name,
        organizationId,
      });

      return {
        ...created,
        name: item.name,
        offer: createdOffer,
        recipe: boundRecipe,
      };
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
