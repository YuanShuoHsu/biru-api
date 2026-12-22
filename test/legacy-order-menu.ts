// 改讀品牌目錄前的點餐菜單實作，凍結在這裡給比對測試用：
// 同一份舊菜單資料，搬到目錄後新實作要回傳一樣的結果。PR 9 移除舊菜單表時一起刪掉。
import { Inject, Injectable } from '@nestjs/common';

import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import {
  catalogItemExcludedModifier,
  catalogModifier,
  catalogModifierRule,
} from '../src/db/schema/catalog.js';
import {
  DEFAULT_LANGUAGE,
  type Language,
  type LocalizedText,
  type ServingTemperature,
} from '../src/db/schema/enums.js';
import {
  menu,
  menuItem,
  menuItemAddOn,
  menuItemModifierGroup,
  menuSection,
  modifier,
  modifierGroup,
  offer,
  type Modifier,
  type ModifierGroup,
  type Offer,
} from '../src/db/schema/menus.js';
import type { DrizzleDB } from '../src/drizzle/drizzle.module.js';
import { DRIZZLE } from '../src/drizzle/drizzle.module.js';
import {
  imageRefQuery,
  withImageRefUrl,
  type WithImageRef,
} from '../src/images/image-url.js';
import { MenuStockService } from '../src/inventory/menu-stock.service.js';
import {
  UNDERIVABLE_LABELS,
  recipeLabelsOf,
  type RecipeLabels,
} from '../src/inventory/recipe-labels.js';
import {
  MenuItemSalesService,
  SALES_WINDOW_DAYS,
  getSalesWindowStart,
} from '../src/orders/menu-item-sales.service.js';

import type { OrderMenuResponseDto } from '../src/menus/dto/order-menu-response.dto.js';
import {
  toModifierRules,
  type ModifierRules,
} from '../src/menus/modifier-rules.js';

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

const isDiscontinued = ({
  offers,
}: {
  offers: Pick<Offer, 'availability'>[];
}): boolean => offers[0]?.availability === 'Discontinued';

const getActiveAddOnMenuItems = <
  Item extends { id: string; offers: Pick<Offer, 'availability'>[] },
>({
  addOnMenuItem,
  addOnMenuSection,
  menuItemId,
}: {
  addOnMenuItem: Item | null;
  addOnMenuSection: { menuItems: Item[] } | null;
  menuItemId: string;
}): Item[] =>
  (addOnMenuItem ? [addOnMenuItem] : addOnMenuSection?.menuItems || []).filter(
    (entry) => entry.id !== menuItemId && !isDiscontinued(entry),
  );

const modifierGroupsQuery = {
  orderBy: [
    asc(menuItemModifierGroup.sortOrder),
    asc(menuItemModifierGroup.id),
  ],
  with: {
    modifierGroup: {
      with: {
        modifiers: {
          ...imageRefQuery,
          orderBy: [asc(modifier.sortOrder), asc(modifier.id)],
        },
      },
    },
  },
};

const mapModifierGroups = (
  modifierGroups: {
    sortOrder: number;
    modifierGroup: ModifierGroup & { modifiers: WithImageRef<Modifier>[] };
  }[],
  lang: Language,
  priceCurrency: string,
  servingTemperaturesOf: Map<string, ServingTemperature[]>,
  modifierRules: ModifierRules,
  excludedModifierIds: string[],
  modifierLabels: Map<string, RecipeLabels>,
) => {
  const listedModifiers = modifierGroups.flatMap(({ modifierGroup }) =>
    modifierGroup.modifiers.filter(
      ({ availability, id }) =>
        availability !== 'Discontinued' && !excludedModifierIds.includes(id),
    ),
  );
  const listedIdsAmong = (catalogModifierIds: Set<string> | undefined) =>
    listedModifiers
      .filter(
        ({ catalogModifierId }) =>
          catalogModifierId && catalogModifierIds?.has(catalogModifierId),
      )
      .map(({ id }) => id);
  const ruleIdsOf = (catalogModifierId: string | null) => {
    const rules = catalogModifierId
      ? modifierRules.get(catalogModifierId)
      : undefined;
    const requiresModifierIds = listedIdsAmong(rules?.requires);
    return {
      requiresModifierIds,
      requiredModifiersMissing:
        !!rules?.requires.size && requiresModifierIds.length === 0,
      excludesModifierIds: listedIdsAmong(rules?.excludes),
    };
  };

  return modifierGroups
    .map(({ sortOrder, modifierGroup: group }) => ({
      id: group.id,
      displayName: localize(group.displayName, lang) || '',
      minSelectionCount: group.minSelectionCount,
      maxSelectionCount: group.maxSelectionCount,
      sortOrder,
      modifiers: group.modifiers
        .filter((mod) => mod.availability !== 'Discontinued')
        .map((mod) => ({
          ...withImageRefUrl('modifier', mod),
          modifierGroupId: group.id,
          priceCurrency,
          displayName: localize(mod.displayName, lang) || '',
          servingTemperatures: servingTemperaturesOf.get(mod.id) ?? null,
          ...ruleIdsOf(mod.catalogModifierId),
          spiceLevel: null,
          ownCupDiscount: null,
          labels: modifierLabels.get(mod.id) ?? UNDERIVABLE_LABELS,
        })),
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    }))
    .filter(
      ({ minSelectionCount, modifiers }) =>
        minSelectionCount > 0 || modifiers.length > 0,
    );
};

@Injectable()
export class LegacyPublicMenusService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly menuItemSalesService: MenuItemSalesService,
    private readonly menuStockService: MenuStockService,
  ) {}

  async findOrderMenu(
    organizationId: string,
    lang: Language,
  ): Promise<OrderMenuResponseDto | null> {
    await this.menuStockService.resetDailyLimits(organizationId);

    const [orderMenu, salesByMenuItemId] = await Promise.all([
      this.db.query.menu.findFirst({
        ...imageRefQuery,
        where: eq(menu.organizationId, organizationId),
        with: {
          organization: { columns: { currency: true } },
          menuSections: {
            ...imageRefQuery,
            orderBy: [asc(menuSection.sortOrder), asc(menuSection.id)],
            with: {
              menuItems: {
                ...imageRefQuery,
                orderBy: [asc(menuItem.sortOrder), asc(menuItem.id)],
                with: {
                  offers: { orderBy: [asc(offer.createdAt), asc(offer.id)] },
                  addOns: {
                    orderBy: [
                      asc(menuItemAddOn.sortOrder),
                      asc(menuItemAddOn.id),
                    ],
                    with: {
                      addOnMenuItem: {
                        ...imageRefQuery,
                        with: {
                          offers: {
                            orderBy: [asc(offer.createdAt), asc(offer.id)],
                          },
                        },
                      },
                      addOnMenuSection: {
                        columns: { id: true },
                        with: {
                          menuItems: {
                            ...imageRefQuery,
                            orderBy: [
                              asc(menuItem.sortOrder),
                              asc(menuItem.id),
                            ],
                            with: {
                              offers: {
                                orderBy: [asc(offer.createdAt), asc(offer.id)],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  modifierGroups: modifierGroupsQuery,
                },
              },
            },
          },
        },
      }),
      this.menuItemSalesService.getSalesByMenuItemId(
        organizationId,
        getSalesWindowStart(SALES_WINDOW_DAYS),
      ),
    ]);
    if (!orderMenu) return null;

    const addOnItemIds = [
      ...new Set(
        orderMenu.menuSections.flatMap(({ menuItems }) =>
          menuItems.flatMap(({ addOns }) =>
            addOns.flatMap((addOn) =>
              getActiveAddOnMenuItems(addOn).map(({ id }) => id),
            ),
          ),
        ),
      ),
    ];

    const menuItemIds = [
      ...orderMenu.menuSections.flatMap(({ menuItems }) =>
        menuItems.map(({ id }) => id),
      ),
      ...addOnItemIds,
    ];

    const menuCatalogModifierIds = this.db
      .select({ id: modifier.catalogModifierId })
      .from(modifier)
      .innerJoin(modifierGroup, eq(modifierGroup.id, modifier.modifierGroupId))
      .where(eq(modifierGroup.menuId, orderMenu.id));
    const pendingModifierRules = this.db
      .select({
        catalogModifierId: catalogModifierRule.catalogModifierId,
        otherCatalogModifierId: catalogModifierRule.otherCatalogModifierId,
        kind: catalogModifierRule.kind,
      })
      .from(catalogModifierRule)
      .where(
        inArray(catalogModifierRule.catalogModifierId, menuCatalogModifierIds),
      )
      .execute();
    // 先接住，否則下面的 Promise.all 先失敗時它會變成 unhandled rejection
    pendingModifierRules.catch(() => undefined);

    const [
      addOnModifierGroupRows,
      modifierTemperatures,
      excludedModifiers,
      labels,
    ] = await Promise.all([
      addOnItemIds.length > 0
        ? this.db.query.menuItemModifierGroup.findMany({
            where: inArray(menuItemModifierGroup.menuItemId, addOnItemIds),
            ...modifierGroupsQuery,
          })
        : Promise.resolve([]),
      this.db
        .select({
          id: modifier.id,
          servingTemperatures: catalogModifier.servingTemperatures,
        })
        .from(modifier)
        .innerJoin(
          modifierGroup,
          eq(modifierGroup.id, modifier.modifierGroupId),
        )
        .innerJoin(
          catalogModifier,
          eq(catalogModifier.id, modifier.catalogModifierId),
        )
        .where(
          and(
            eq(modifierGroup.menuId, orderMenu.id),
            isNotNull(catalogModifier.servingTemperatures),
          ),
        ),
      this.db
        .select({ menuItemId: menuItem.id, modifierId: modifier.id })
        .from(catalogItemExcludedModifier)
        .innerJoin(
          menuItem,
          eq(menuItem.catalogItemId, catalogItemExcludedModifier.catalogItemId),
        )
        .innerJoin(
          modifier,
          eq(
            modifier.catalogModifierId,
            catalogItemExcludedModifier.catalogModifierId,
          ),
        )
        .innerJoin(
          modifierGroup,
          eq(modifierGroup.id, modifier.modifierGroupId),
        )
        .where(
          and(
            inArray(menuItem.id, menuItemIds),
            eq(modifierGroup.menuId, orderMenu.id),
          ),
        )
        .orderBy(asc(modifier.id)),
      recipeLabelsOf(this.db, organizationId),
    ]);
    const servingTemperaturesOf = new Map(
      modifierTemperatures.flatMap(({ id, servingTemperatures }) =>
        servingTemperatures ? [[id, servingTemperatures] as const] : [],
      ),
    );

    const excludedModifierIdsOf = new Map<string, string[]>();
    for (const { menuItemId, modifierId } of excludedModifiers)
      excludedModifierIdsOf.set(menuItemId, [
        ...(excludedModifierIdsOf.get(menuItemId) ?? []),
        modifierId,
      ]);

    const modifierRules = toModifierRules(await pendingModifierRules);

    const addOnRowsByItemId = new Map<string, typeof addOnModifierGroupRows>();
    for (const row of addOnModifierGroupRows) {
      const rows = addOnRowsByItemId.get(row.menuItemId) || [];
      rows.push(row);
      addOnRowsByItemId.set(row.menuItemId, rows);
    }

    const priceCurrency = orderMenu.organization.currency;

    const addOnModifierGroupsByItemId = new Map(
      [...addOnRowsByItemId].map(([itemId, rows]) => [
        itemId,
        mapModifierGroups(
          rows,
          lang,
          priceCurrency,
          servingTemperaturesOf,
          modifierRules,
          excludedModifierIdsOf.get(itemId) ?? [],
          labels.modifiers,
        ),
      ]),
    );

    const sections = orderMenu.menuSections
      .map((section) => ({
        ...withImageRefUrl('menuSection', section),
        name: localize(section.name, lang) || '',
        description: localize(section.description, lang),
        menuItems: section.menuItems
          .filter((entry) => !isDiscontinued(entry))
          .map(({ addOns, modifierGroups, offers, ...item }) => ({
            ...withImageRefUrl('menuItem', item),
            offers: offers.map((row) => ({ ...row, priceCurrency })),
            name: localize(item.name, lang) || '',
            description: localize(item.description, lang),
            sold: salesByMenuItemId.get(item.id) || 0,
            addOns: addOns.map(
              ({ addOnMenuItem, addOnMenuSection, ...addOn }) => ({
                ...addOn,
                menuItems: getActiveAddOnMenuItems({
                  addOnMenuItem,
                  addOnMenuSection,
                  menuItemId: item.id,
                }).map(
                  ({
                    availableModes,
                    fixedSweetnessLevel,
                    id,
                    imageRef,
                    name,
                    offers,
                    recommendedServingTemperatureLevel,
                    recommendedSweetnessLevel,
                    servingTemperatures,
                    sweetness,
                  }) => ({
                    id,
                    name: localize(name, lang) || '',
                    imageUrl: withImageRefUrl('menuItem', { id, imageRef })
                      .imageUrl,
                    availableModes,
                    servingTemperatures,
                    recommendedServingTemperatureLevel,
                    sweetness,
                    fixedSweetnessLevel,
                    recommendedSweetnessLevel,
                    recommendedSpiceLevel: null,
                    fixedSpiceLevel: null,
                    offers: offers.map((row) => ({ ...row, priceCurrency })),
                    labels: labels.menuItems.get(id) ?? UNDERIVABLE_LABELS,
                    modifierGroups: addOnModifierGroupsByItemId.get(id) || [],
                    excludedModifierIds: excludedModifierIdsOf.get(id) ?? [],
                    addOnPrice: null,
                  }),
                ),
              }),
            ),
            modifierGroups: mapModifierGroups(
              modifierGroups,
              lang,
              priceCurrency,
              servingTemperaturesOf,
              modifierRules,
              excludedModifierIdsOf.get(item.id) ?? [],
              labels.modifiers,
            ),
            excludedModifierIds: excludedModifierIdsOf.get(item.id) ?? [],
            comboGroups: [],
            minComboSurcharge: null,
            labels: labels.menuItems.get(item.id) ?? UNDERIVABLE_LABELS,
            recommendedSpiceLevel: null,
            fixedSpiceLevel: null,
          })),
      }))
      .filter(({ menuItems }) => menuItems.length > 0);

    return {
      id: orderMenu.id,
      name: localize(orderMenu.name, lang) || '',
      description: localize(orderMenu.description, lang),
      imageUrl: withImageRefUrl('menu', orderMenu).imageUrl,
      currency: priceCurrency,
      sections,
      createdAt: orderMenu.createdAt,
      updatedAt: orderMenu.updatedAt,
    };
  }
}
