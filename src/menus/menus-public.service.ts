import { Inject, Injectable } from '@nestjs/common';

import { asc, eq, inArray } from 'drizzle-orm';
import { OWN_CUP_DISCOUNT } from '../common/constants/own-cup.js';
import type { CatalogMediaResponseDto } from '../catalog/dto/catalog-media.dto.js';
import {
  catalogItem,
  catalogSection,
  type CatalogItem,
} from '../db/schema/catalog.js';
import {
  cupSizeEnum,
  DEFAULT_LANGUAGE,
  type Language,
  type LocalizedText,
  type RestrictedDiet,
} from '../db/schema/enums.js';
import { menu, menuSection } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { withImageUrl } from '../images/image-url.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import {
  UNDERIVABLE_LABELS,
  recipeLabelsOf,
  type RecipeLabels,
} from '../inventory/recipe-labels.js';
import {
  MenuItemSalesService,
  SALES_WINDOW_DAYS,
  getSalesWindowStart,
} from '../orders/menu-item-sales.service.js';
import { sectionAncestry } from '../orders/order-pricing.service.js';
import {
  loadListedPromotions,
  promotionsFor,
} from '../promotions/item-promotion.js';

import type {
  OrderMenuAddOnResponseDto,
  OrderMenuComboGroupResponseDto,
  OrderMenuResponseDto,
} from './dto/order-menu-response.dto.js';
import { discountedAddOnPrice, isAddOnTarget } from './add-on.js';
import { caffeineLevelOf, highestCaffeineLevel } from './caffeine-level.js';
import {
  cheapestComboSurcharge,
  comboChoiceOf,
  comboSurcharge,
} from './combo.js';
import { findStoreDiningRules } from './dining-rules.js';
import type { ModifierRules } from './modifier-rules.js';
import {
  isSectionHidden,
  later,
  listedOffer,
  loadAddOns,
  loadComboGroups,
  loadExcludedModifierIds,
  loadItemModifierGroups,
  loadListings,
  loadMedia,
  loadModifierOverrides,
  loadModifierRules,
  ownedByStore,
  storeModifier,
  type ItemModifierGroupRow,
  type StoreModifierOverride,
} from './store-catalog-reads.js';
import { listPrice, storePrice } from './store-price.js';

export const localize = (
  text: LocalizedText | null | undefined,
  lang: Language,
): string | null => {
  if (!text) return null;

  return (
    text[lang] ||
    text[DEFAULT_LANGUAGE] ||
    Object.values(text).find(Boolean) ||
    null
  );
};

// 手動勾選的飲食類型也是宣稱；原料標示沒填完前，由成分決定的類型都不顯示
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=L0040001&flno=28
const DIETS_REQUIRING_LABELS: RestrictedDiet[] = [
  'GlutenFreeDiet',
  'HalalDiet',
  'HinduDiet',
  'KosherDiet',
  'LowLactoseDiet',
  'VeganDiet',
  'VegetarianDiet',
];

const listedDiets = (
  { suitableForDiet }: { suitableForDiet: RestrictedDiet[] | null },
  { complete }: RecipeLabels,
) =>
  complete
    ? suitableForDiet
    : (suitableForDiet?.filter(
        (diet) => !DIETS_REQUIRING_LABELS.includes(diet),
      ) ?? null);

const drinkLabelsOf = ({
  drinkFacts,
  ingredientOrigins,
}: Pick<CatalogItem, 'drinkFacts' | 'ingredientOrigins'>) => ({
  drinkFacts: cupSizeEnum.enumValues.flatMap((size) =>
    drinkFacts
      .filter(({ cupSize }) => cupSize === size)
      .map((facts) => ({
        ...facts,
        caffeineLevel: caffeineLevelOf(facts.caffeineMaxMg),
      })),
  ),
  caffeineLevel: highestCaffeineLevel(drinkFacts),
  ingredientOrigins,
});

const mapModifierGroups = (
  modifierGroups: ItemModifierGroupRow[],
  lang: Language,
  priceCurrency: string,
  overrides: Map<string, StoreModifierOverride>,
  modifierRules: ModifierRules,
  excludedModifierIds: string[],
  modifierLabels: Map<string, RecipeLabels>,
  mediaOf: Map<string, CatalogMediaResponseDto[]>,
) => {
  const groups = modifierGroups.map(
    ({ sortOrder, catalogModifierGroup: group }) => ({
      group,
      sortOrder,
      modifiers: group.modifiers.map((mod) =>
        storeModifier(mod, overrides.get(mod.id)),
      ),
    }),
  );
  const listedModifierIds = new Set(
    groups.flatMap(({ modifiers }) =>
      modifiers
        .filter(
          ({ availability, id }) =>
            availability !== 'Discontinued' &&
            !excludedModifierIds.includes(id),
        )
        .map(({ id }) => id),
    ),
  );
  const listedIdsAmong = (catalogModifierIds: Set<string> | undefined) =>
    [...listedModifierIds].filter((id) => catalogModifierIds?.has(id));
  const ruleIdsOf = (catalogModifierId: string) => {
    const rules = modifierRules.get(catalogModifierId);
    const requiresModifierIds = listedIdsAmong(rules?.requires);
    return {
      requiresModifierIds,
      requiredModifiersMissing:
        !!rules?.requires.size && requiresModifierIds.length === 0,
      excludesModifierIds: listedIdsAmong(rules?.excludes),
    };
  };

  return groups
    .map(({ group, modifiers, sortOrder }) => ({
      id: group.id,
      displayName: localize(group.displayName, lang) || '',
      minSelectionCount: group.minSelectionCount,
      maxSelectionCount: group.maxSelectionCount,
      sortOrder,
      modifiers: modifiers
        .filter((mod) => mod.availability !== 'Discontinued')
        .map((mod) => ({
          id: mod.id,
          modifierGroupId: mod.modifierGroupId,
          displayName: localize(mod.displayName, lang) || '',
          imageUrl: mod.image,
          media: mediaOf.get(mod.id) ?? [],
          priceAdjustment: mod.priceAdjustment,
          ownCupDiscount: mod.customerProvidedCup ? OWN_CUP_DISCOUNT : null,
          priceCurrency,
          availability: mod.availability,
          inventoryLevel: mod.inventoryLevel,
          dailyLimit: mod.dailyLimit,
          eligibleQuantity: mod.eligibleQuantity,
          availableModes: mod.availableModes,
          servingTemperatures: mod.servingTemperatures,
          ...ruleIdsOf(mod.id),
          spiceLevel: mod.spiceLevel,
          labels: modifierLabels.get(mod.id) ?? UNDERIVABLE_LABELS,
          sortOrder: mod.sortOrder,
          createdAt: mod.createdAt,
          updatedAt: mod.updatedAt,
        })),
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    }))
    .filter(
      ({ minSelectionCount, modifiers }) =>
        minSelectionCount > 0 || modifiers.length > 0,
    );
};

type OrderMenuReads = {
  current: Promise<OrderMenuResponseDto | null>;
  next?: Promise<OrderMenuResponseDto | null>;
};

@Injectable()
export class PublicMenusService {
  private readonly orderMenuReads = new Map<string, OrderMenuReads>();

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly menuItemSalesService: MenuItemSalesService,
    private readonly menuStockService: MenuStockService,
  ) {}

  findOrderMenu(
    organizationId: string,
    lang: Language,
  ): Promise<OrderMenuResponseDto | null> {
    const key = `${lang}:${organizationId}`;
    const reads = this.orderMenuReads.get(key);
    if (!reads) return this.startOrderMenuRead(key, organizationId, lang);

    return (reads.next ??= reads.current
      .catch(() => null)
      .then(() => this.startOrderMenuRead(key, organizationId, lang)));
  }

  private startOrderMenuRead(
    key: string,
    organizationId: string,
    lang: Language,
  ): Promise<OrderMenuResponseDto | null> {
    const reads: OrderMenuReads = {
      current: this.readOrderMenu(organizationId, lang).finally(() => {
        if (!reads.next) this.orderMenuReads.delete(key);
      }),
    };
    this.orderMenuReads.set(key, reads);
    return reads.current;
  }

  private async readOrderMenu(
    organizationId: string,
    lang: Language,
  ): Promise<OrderMenuResponseDto | null> {
    await this.menuStockService.resetDailyLimits(organizationId);

    const [orderMenu, salesByMenuItemId] = await Promise.all([
      this.db.query.menu.findFirst({
        where: eq(menu.organizationId, organizationId),
        with: { organization: { columns: { currency: true } } },
      }),
      this.menuItemSalesService.getSalesByMenuItemId(
        organizationId,
        getSalesWindowStart(SALES_WINDOW_DAYS),
      ),
    ]);
    if (!orderMenu) return null;

    const now = new Date();
    const [
      listings,
      sectionRows,
      sectionSettings,
      overrides,
      labels,
      promotions,
      notice,
    ] = await Promise.all([
      loadListings(this.db, orderMenu.id),
      this.db.query.catalogSection.findMany({
        where: ownedByStore(catalogSection.ownerOrganizationId, organizationId),
        orderBy: [asc(catalogSection.sortOrder), asc(catalogSection.id)],
      }),
      this.db
        .select({
          catalogSectionId: menuSection.catalogSectionId,
          hidden: menuSection.hidden,
          updatedAt: menuSection.updatedAt,
        })
        .from(menuSection)
        .where(eq(menuSection.menuId, orderMenu.id)),
      loadModifierOverrides(this.db, orderMenu.id),
      recipeLabelsOf(this.db, organizationId),
      loadListedPromotions(this.db, organizationId, now),
      findStoreDiningRules(this.db, orderMenu),
    ]);

    const catalogItemIds = listings.map(({ catalogItemId }) => catalogItemId);
    const [
      catalogItems,
      itemModifierGroups,
      addOnRows,
      comboGroupRows,
      excludedModifierIdsOf,
    ] = await Promise.all([
      catalogItemIds.length > 0
        ? this.db.query.catalogItem.findMany({
            where: inArray(catalogItem.id, catalogItemIds),
            orderBy: [asc(catalogItem.sortOrder), asc(catalogItem.id)],
          })
        : Promise.resolve([]),
      loadItemModifierGroups(this.db, catalogItemIds),
      loadAddOns(this.db, catalogItemIds),
      loadComboGroups(this.db, catalogItemIds),
      loadExcludedModifierIds(this.db, catalogItemIds),
    ]);
    const catalogModifierIds = [
      ...new Set(
        itemModifierGroups.flatMap(({ catalogModifierGroup }) =>
          catalogModifierGroup.modifiers.map(({ id }) => id),
        ),
      ),
    ];
    const [modifierRules, mediaOf] = await Promise.all([
      loadModifierRules(this.db, catalogModifierIds),
      loadMedia(this.db, catalogItemIds, catalogModifierIds),
    ]);

    const priceCurrency = orderMenu.organization.currency;
    const parentSectionIdOf = new Map(
      sectionRows.map(({ id, parentCatalogSectionId }) => [
        id,
        parentCatalogSectionId,
      ]),
    );
    const hiddenSectionIds = new Set(
      sectionSettings.flatMap(({ catalogSectionId, hidden }) =>
        hidden ? [catalogSectionId] : [],
      ),
    );
    const settingsUpdatedAtOf = new Map(
      sectionSettings.map(
        ({ catalogSectionId, updatedAt }) =>
          [catalogSectionId, updatedAt] as const,
      ),
    );

    const listingOf = new Map(
      listings.map((listing) => [listing.catalogItemId, listing] as const),
    );
    const listedItems = catalogItems.flatMap((item) => {
      const listing = listingOf.get(item.id);
      return listing ? [{ item, listing }] : [];
    });
    const isVisible = ({
      item,
      listing,
    }: (typeof listedItems)[number]): boolean =>
      !item.discontinued &&
      listing.offers[0]?.availability !== 'Discontinued' &&
      !isSectionHidden(
        parentSectionIdOf,
        hiddenSectionIds,
        item.catalogSectionId,
      );
    const visibleItems = listedItems.filter(isVisible);

    const groupsOf = new Map<string, ItemModifierGroupRow[]>();
    for (const row of itemModifierGroups)
      groupsOf.set(row.catalogItemId, [
        ...(groupsOf.get(row.catalogItemId) ?? []),
        row,
      ]);
    // 食譜綁在門市的覆寫列上，改用目錄選項 id 查
    const modifierLabels = new Map(
      [...overrides].flatMap(([catalogModifierId, { id }]) => {
        const found = labels.modifiers.get(id);
        return found ? [[catalogModifierId, found] as const] : [];
      }),
    );
    const labelsOf = (entry: (typeof listedItems)[number]) =>
      labels.menuItems.get(entry.listing.id) ?? UNDERIVABLE_LABELS;
    const modifierGroupsOf = (catalogItemId: string) =>
      mapModifierGroups(
        groupsOf.get(catalogItemId) ?? [],
        lang,
        priceCurrency,
        overrides,
        modifierRules,
        excludedModifierIdsOf.get(catalogItemId) ?? [],
        modifierLabels,
        mediaOf,
      );
    type ListedItem = (typeof listedItems)[number];
    const listedPromotionsOf = (
      { id: catalogItemId, catalogSectionId }: ListedItem['item'],
      price: string | null,
    ) =>
      promotionsFor(
        promotions,
        {
          catalogItemId,
          sectionIds: sectionAncestry(parentSectionIdOf, catalogSectionId),
        },
        Number(price ?? 0),
      ).map(({ price: promoted, promotion }) => ({
        id: promotion.id,
        name: localize(promotion.name, lang) || '',
        price: promoted.toFixed(2),
        isMemberOnly: promotion.isMemberOnly,
        availableHours: promotion.availableHours,
        validFrom: promotion.validFrom,
        validThrough: promotion.validThrough,
      }));
    const offersOf = ({ item, listing }: ListedItem, soldOut = false) =>
      listing.offers.map((row) => ({
        ...listedOffer(row, item, now),
        promotions: listedPromotionsOf(item, listPrice(row, item)),
        menuSectionId: null,
        priceCurrency,
        ...((soldOut || !storePrice(row, item, now)) && {
          availability: 'SoldOut' as const,
        }),
      }));
    const optionItemOf = (entry: ListedItem, soldOut = false) => ({
      id: entry.listing.id,
      name: localize(entry.item.name, lang) || '',
      imageUrl: entry.item.image,
      media: mediaOf.get(entry.item.id) ?? [],
      availableModes: entry.listing.availableModes,
      servingTemperatures: entry.item.servingTemperatures,
      recommendedServingTemperatureLevel:
        entry.item.recommendedServingTemperatureLevel,
      sweetness: entry.item.sweetness,
      fixedSweetnessLevel: entry.item.fixedSweetnessLevel,
      recommendedSweetnessLevel: entry.item.recommendedSweetnessLevel,
      recommendedSpiceLevel: entry.item.recommendedSpiceLevel,
      fixedSpiceLevel: entry.item.fixedSpiceLevel,
      ...drinkLabelsOf(entry.item),
      offers: offersOf(entry, soldOut),
      labels: labelsOf(entry),
      modifierGroups: modifierGroupsOf(entry.item.id),
      excludedModifierIds: excludedModifierIdsOf.get(entry.item.id) ?? [],
    });

    const comboItemIds = new Set(
      comboGroupRows.map(({ catalogItemId }) => catalogItemId),
    );
    // 套餐不能當加購，也不能當另一個套餐的選項
    const optionItems = visibleItems.filter(
      ({ item }) => !comboItemIds.has(item.id),
    );

    const catalogOptionOf = ({
      id: catalogItemId,
      catalogSectionId,
    }: ListedItem['item']) => ({ catalogItemId, catalogSectionId });
    const addOnsOf = (parent: ListedItem): OrderMenuAddOnResponseDto[] => {
      const links = addOnRows.filter(
        ({ catalogItemId }) => catalogItemId === parent.item.id,
      );
      return links.flatMap((addOn) => {
        const target = addOn.addOnCatalogItemId
          ? listedItems.find(({ item }) => item.id === addOn.addOnCatalogItemId)
          : undefined;
        if (addOn.addOnCatalogItemId && !target) return [];
        return [
          {
            id: addOn.id,
            menuItemId: parent.listing.id,
            addOnMenuItemId: target?.listing.id ?? null,
            addOnMenuSectionId: addOn.addOnCatalogSectionId,
            sortOrder: addOn.sortOrder,
            createdAt: addOn.createdAt,
            updatedAt: addOn.updatedAt,
            menuItems: optionItems
              .filter(
                ({ item }) =>
                  item.id !== parent.item.id &&
                  isAddOnTarget(addOn, catalogOptionOf(item)),
              )
              .map((entry) => ({
                ...optionItemOf(entry),
                addOnPrice: discountedAddOnPrice(
                  links,
                  catalogOptionOf(entry.item),
                  storePrice(entry.listing.offers[0], entry.item, now),
                ),
              })),
          },
        ];
      });
    };

    const comboGroupsOf = (
      parent: ListedItem,
    ): OrderMenuComboGroupResponseDto[] =>
      comboGroupRows
        .filter(({ catalogItemId }) => catalogItemId === parent.item.id)
        .map((group) => ({
          id: group.id,
          displayName: localize(group.displayName, lang) || '',
          minSelectionCount: group.minSelectionCount,
          maxSelectionCount: group.maxSelectionCount,
          sortOrder: group.sortOrder,
          menuItems: group.choices.flatMap((choice) =>
            optionItems
              .filter(
                ({ item }) =>
                  comboChoiceOf(group.choices, catalogOptionOf(item)) ===
                  choice,
              )
              .map((entry) => {
                const price = listPrice(entry.listing.offers[0], entry.item);
                return {
                  ...optionItemOf(entry, price === null),
                  surcharge: comboSurcharge(choice, group, price),
                };
              }),
          ),
          createdAt: group.createdAt,
          updatedAt: group.updatedAt,
        }));
    const comboOf = (parent: ListedItem) => {
      const comboGroups = comboGroupsOf(parent);
      if (comboGroups.length === 0)
        return {
          comboGroups,
          minComboSurcharge: null,
          minComboSurchargesByMode: [],
          offers: offersOf(parent),
        };

      const surchargesByMode = parent.listing.availableModes.flatMap((mode) => {
        const surcharge = cheapestComboSurcharge(
          comboGroups,
          ({ availableModes, offers }) =>
            availableModes.includes(mode) &&
            offers[0]?.availability !== 'SoldOut',
        );
        return surcharge === null ? [] : [{ mode, surcharge }];
      });
      const orderableSurcharges = surchargesByMode.map(
        ({ surcharge }) => surcharge,
      );
      const soldOut = orderableSurcharges.length === 0;
      const minComboSurcharge = soldOut
        ? cheapestComboSurcharge(comboGroups)
        : Math.min(...orderableSurcharges);
      return {
        comboGroups,
        minComboSurcharge: minComboSurcharge?.toFixed(2) ?? null,
        minComboSurchargesByMode: surchargesByMode.map(
          ({ mode, surcharge }) => ({ mode, surcharge: surcharge.toFixed(2) }),
        ),
        offers: offersOf(parent, soldOut),
      };
    };

    const sections = sectionRows
      .map((section) => ({
        ...withImageUrl(section),
        menuId: orderMenu.id,
        parentSectionId: section.parentCatalogSectionId,
        name: localize(section.name, lang) || '',
        description: localize(section.description, lang),
        updatedAt: later(
          section.updatedAt,
          settingsUpdatedAtOf.get(section.id) ?? section.updatedAt,
        ),
        menuItems: visibleItems
          .filter(({ item }) => item.catalogSectionId === section.id)
          .map((entry) => ({
            id: entry.listing.id,
            menuId: entry.listing.menuId,
            catalogItemId: entry.item.id,
            menuSectionId: entry.item.catalogSectionId,
            name: localize(entry.item.name, lang) || '',
            description: localize(entry.item.description, lang),
            imageUrl: entry.item.image,
            media: mediaOf.get(entry.item.id) ?? [],
            suitableForDiet: listedDiets(entry.item, labelsOf(entry)),
            servingTemperatures: entry.item.servingTemperatures,
            recommendedServingTemperatureLevel:
              entry.item.recommendedServingTemperatureLevel,
            sweetness: entry.item.sweetness,
            fixedSweetnessLevel: entry.item.fixedSweetnessLevel,
            recommendedSweetnessLevel: entry.item.recommendedSweetnessLevel,
            recommendedSpiceLevel: entry.item.recommendedSpiceLevel,
            fixedSpiceLevel: entry.item.fixedSpiceLevel,
            availableModes: entry.listing.availableModes,
            nutrition: entry.item.nutrition,
            ...drinkLabelsOf(entry.item),
            sortOrder: entry.item.sortOrder,
            sold: salesByMenuItemId.get(entry.listing.id) || 0,
            ...comboOf(entry),
            addOns: addOnsOf(entry),
            modifierGroups: modifierGroupsOf(entry.item.id),
            excludedModifierIds: excludedModifierIdsOf.get(entry.item.id) ?? [],
            labels: labelsOf(entry),
            createdAt: entry.listing.createdAt,
            updatedAt: later(entry.listing.updatedAt, entry.item.updatedAt),
          })),
      }))
      .filter(({ menuItems }) => menuItems.length > 0)
      .map(
        ({
          id,
          menuId,
          parentSectionId,
          name,
          description,
          imageUrl,
          sortOrder,
          menuItems,
          createdAt,
          updatedAt,
        }) => ({
          id,
          menuId,
          parentSectionId,
          name,
          description,
          imageUrl,
          sortOrder,
          menuItems,
          createdAt,
          updatedAt,
        }),
      );

    return {
      id: orderMenu.id,
      name: localize(notice.name, lang) || '',
      description: localize(notice.description, lang),
      imageUrl: orderMenu.image,
      currency: priceCurrency,
      sections,
      createdAt: orderMenu.createdAt,
      updatedAt: orderMenu.updatedAt,
    };
  }
}
