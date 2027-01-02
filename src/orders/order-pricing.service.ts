import { randomUUID } from 'crypto';

import { HttpException, Inject, Injectable } from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';

import { OWN_CUP_DISCOUNT } from '../common/constants/own-cup.js';
import {
  DEFAULT_CUP_SEAL,
  SERVING_TEMPERATURE_OF_LEVEL,
} from '../common/constants/serving-temperature.js';
import { toLanguage } from '../common/utils/language.js';
import { isWithinOpeningHours } from '../common/utils/opening-hours.js';
import { sumOrderItems } from '../common/utils/order-items.js';

import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  catalogItem,
  catalogModifier,
  type CatalogModifier,
  type CatalogModifierGroup,
} from '../db/schema/catalog.js';
import {
  DEFAULT_LANGUAGE,
  type CupSeal,
  type LocalizedText,
  type ServingTemperatureLevel,
  type StaffBenefit,
  type SweetnessLevel,
} from '../db/schema/enums.js';
import type { ItemAvailability } from '../db/schema/menus.js';
import { takeawayPackaging } from '../db/schema/inventory.js';
import { menu, menuItem, modifier, offer } from '../db/schema/menus.js';
import type {
  OrderItemAddOnSnapshot,
  OrderItemModifierSnapshot,
  OrderItemPromotionSnapshot,
  OrderMode,
} from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { discountedAddOnPrice, isAddOnTarget } from '../menus/add-on.js';
import { comboChoiceOf, comboSurcharge } from '../menus/combo.js';
import { localize } from '../menus/menus-public.service.js';
import type { ModifierRules } from '../menus/modifier-rules.js';
import {
  isSectionHidden,
  loadAddOns,
  loadComboGroups,
  loadExcludedModifierIds,
  loadHiddenSectionIds,
  loadItemModifierGroups,
  loadModifierOverrides,
  loadModifierRules,
  loadSectionParents,
  storeModifier,
  type StoreModifierOverride,
} from '../menus/store-catalog-reads.js';
import { listPrice } from '../menus/store-price.js';
import { assignPrepaidTickets } from '../prepaid-plans/prepaid-redemptions.js';
import {
  bestPromotionFor,
  loadActivePromotions,
} from '../promotions/item-promotion.js';

import type {
  CreateOrderItemAddOnDto,
  CreateOrderItemDto,
} from './dto/create-order.dto.js';
import type { FrequentItemDto } from './dto/frequent-items.dto.js';
import type { OrderQuoteResponseDto } from './dto/order-quote.dto.js';
import {
  assertEligibleQuantities,
  modifiersPurchasedToday,
  purchasedToday,
  servingsByMenuItemId,
  servingsByModifierId,
  type EligibleQuantityLimit,
} from './eligible-quantity.js';
import {
  badRequestError,
  notFoundError,
  type OrderErrorCode,
} from './order-errors.js';
import { orderTotalsOf } from './order-totals.js';
import { itemLeadTimeMinutes } from './prep-estimate.js';
import { staffDiscountOf } from './staff-discount.js';
import type { StaffOrderContext } from './staff-meals.js';

export const sectionAncestry = (
  parentSectionIdOf: Map<string, string | null>,
  sectionId: string | null,
): string[] => {
  const ids: string[] = [];
  for (
    let id = sectionId;
    id && !ids.includes(id);
    id = parentSectionIdOf.get(id) ?? null
  )
    ids.push(id);
  return ids;
};

const getName = (text: LocalizedText | null | undefined): string =>
  text?.[DEFAULT_LANGUAGE] || Object.values(text || {}).find(Boolean) || '';

const isUnavailable = (availability: ItemAvailability | null | undefined) =>
  availability === 'SoldOut' || availability === 'Discontinued';

const servesTemperature = (
  item: { servingTemperatures: string[] },
  level: ServingTemperatureLevel,
) => item.servingTemperatures.includes(SERVING_TEMPERATURE_OF_LEVEL[level]);

const allowsTemperature = (
  mod: {
    catalogModifier: { servingTemperatures: string[] | null } | null;
  },
  level: ServingTemperatureLevel | null,
) =>
  !level ||
  !mod.catalogModifier?.servingTemperatures ||
  mod.catalogModifier.servingTemperatures.includes(
    SERVING_TEMPERATURE_OF_LEVEL[level],
  );

type ModifierContext = {
  level: ServingTemperatureLevel | null;
  excludedModifierIds: ReadonlySet<string> | undefined;
  rules: ModifierRules;
  offeredModifierIds: ReadonlySet<string>;
  selectedModifierIds: ReadonlySet<string>;
};

const lacksRequiredModifiers = (
  catalogModifierId: string,
  { rules, offeredModifierIds }: ModifierContext,
) => {
  const requires = rules.get(catalogModifierId)?.requires;
  return (
    !!requires?.size && ![...requires].some((id) => offeredModifierIds.has(id))
  );
};

const violatesRules = (
  catalogModifierId: string,
  { rules, selectedModifierIds }: ModifierContext,
) => {
  const rule = rules.get(catalogModifierId);
  if (!rule) return false;
  return (
    [...rule.excludes].some((id) => selectedModifierIds.has(id)) ||
    (rule.requires.size > 0 &&
      ![...rule.requires].some((id) => selectedModifierIds.has(id)))
  );
};

type RuleBoundModifier = {
  catalogModifierId: string | null;
  catalogModifier: { servingTemperatures: string[] | null } | null;
};

const allowsModifierOnItem = (
  mod: RuleBoundModifier,
  context: ModifierContext,
) =>
  allowsTemperature(mod, context.level) &&
  !(
    mod.catalogModifierId &&
    (context.excludedModifierIds?.has(mod.catalogModifierId) ||
      lacksRequiredModifiers(mod.catalogModifierId, context))
  );

const allowsModifier = (mod: RuleBoundModifier, context: ModifierContext) =>
  allowsModifierOnItem(mod, context) &&
  !(mod.catalogModifierId && violatesRules(mod.catalogModifierId, context));

const comboSelectionCount = (
  addOns: Pick<CreateOrderItemAddOnDto, 'comboGroupId'>[],
  { id }: { id: string },
) => addOns.filter(({ comboGroupId }) => comboGroupId === id).length;

const requiredSelectionCount = (
  {
    minSelectionCount,
    modifiers,
  }: Pick<CatalogModifierGroup, 'minSelectionCount'> & {
    modifiers: {
      availability: ItemAvailability | null;
      availableModes: OrderMode[];
      catalogModifierId: string | null;
      catalogModifier: { servingTemperatures: string[] | null } | null;
    }[];
  },
  mode: OrderMode,
  context: ModifierContext,
) => {
  const listed = modifiers.filter(
    ({ availability }) => availability !== 'Discontinued',
  );
  return listed.length === 0 ||
    listed.some(
      (mod) =>
        mod.availableModes.includes(mode) && allowsModifierOnItem(mod, context),
    )
    ? minSelectionCount
    : 0;
};

const sumModifierAdjustments = (
  modifiers: OrderItemModifierSnapshot[],
): number =>
  modifiers.reduce((sum, mod) => sum + Number(mod.priceAdjustment ?? 0), 0);

const usesOwnCup = (modifiers: OrderItemModifierSnapshot[]): boolean =>
  modifiers.some((mod) => mod.customerProvidedCup);

const discountOwnCup = (
  modifiers: OrderItemModifierSnapshot[],
  basePrice: number,
): OrderItemModifierSnapshot[] => {
  const ownCup = modifiers.find((mod) => mod.customerProvidedCup);
  if (!ownCup) return modifiers;
  const discount = Math.min(
    OWN_CUP_DISCOUNT,
    basePrice + sumModifierAdjustments(modifiers),
  );
  return modifiers.map((mod) =>
    mod === ownCup
      ? {
          ...mod,
          priceAdjustment: (
            Number(mod.priceAdjustment ?? 0) - discount
          ).toFixed(2),
        }
      : mod,
  );
};

const cupSealOf = (
  mode: OrderMode,
  hasTakeawayPackaging: boolean,
  servingTemperatureLevel: ServingTemperatureLevel | null,
  modifiers: OrderItemModifierSnapshot[],
): CupSeal | null =>
  mode === 'dineIn' || !servingTemperatureLevel || usesOwnCup(modifiers)
    ? null
    : (modifiers.find((mod) => mod.cupSeal)?.cupSeal ??
      (hasTakeawayPackaging ? DEFAULT_CUP_SEAL : null));

type Customization = Omit<CreateOrderItemDto, 'prepaidQuantity' | 'quantity'>;

const storeModifierEntry = (
  { image: _image, ...catalogRow }: CatalogModifier,
  override: StoreModifierOverride | undefined,
  modifierGroup: CatalogModifierGroup,
) => ({
  ...storeModifier(catalogRow, override),
  catalogModifier: catalogRow,
  modifierGroup,
});

type StoreModifierEntry = ReturnType<typeof storeModifierEntry>;
type StoreModifierGroup = CatalogModifierGroup & {
  modifiers: StoreModifierEntry[];
};

const isClientError = (error: unknown): error is HttpException =>
  error instanceof HttpException && error.getStatus() < 500;

export interface ResolvedOrderItem {
  id: string;
  addOns: OrderItemAddOnSnapshot[];
  // 品項本身的售價，不含選項與加購
  basePrice: string;
  catalogItemId: string;
  // 套餐選到的品項所屬分類；不是套餐時為 null
  comboMenuSectionIds: string[] | null;
  cupSeal: CupSeal | null;
  leadTimeMinutes: number;
  menuItemId: string;
  menuItemName: string;
  menuSectionIds: string[];
  modifiers: OrderItemModifierSnapshot[];
  orderQuantity: number;
  // 用預購券時每份會退的自備杯杯數；品項本身的 5 元已含在券裡，不能從 unitPrice 折
  prepaidOwnCupCount: number;
  // 用預購券抵掉的品項單價；不用券時為 null
  prepaidUnitPrice: string | null;
  priceCurrency: string;
  promotions: OrderItemPromotionSnapshot[];
  servingTemperatureLevel: ServingTemperatureLevel | null;
  staffBenefit?: StaffBenefit;
  // 用員工免費額度抵掉的每份時價；unitPrice 只剩加價
  staffBenefitUnitPrice?: string;
  sweetnessLevel: SweetnessLevel | null;
  unitPrice: string;
}

export const availableAtFor = (mode: OrderMode) =>
  mode === 'pickup' ? null : new Date();

export const unavailableReasonOf = (error: HttpException) => {
  const { code, message } = error.getResponse() as {
    code: OrderErrorCode;
    message: string;
  };
  return { code, message };
};

@Injectable()
export class OrderPricingService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private localName(text: LocalizedText | null | undefined): string {
    return localize(text, toLanguage(I18nContext.current()?.lang)) ?? '';
  }

  private async loadCatalog(organizationId: string, items: Customization[]) {
    const allMenuItemIds = [
      ...new Set([
        ...items.map((i) => i.menuItemId),
        ...items.flatMap((i) => i.addOns.map((a) => a.menuItemId)),
      ]),
    ];

    const requestedModifierIds = new Set([
      ...items.flatMap((i) => Object.values(i.modifiers).flat()),
      ...items.flatMap((i) =>
        i.addOns.flatMap((a) => Object.values(a.modifiers).flat()),
      ),
    ]);

    const orgMenu = await this.db.query.menu.findFirst({
      columns: { id: true },
      where: eq(menu.organizationId, organizationId),
      with: { organization: { columns: { currency: true } } },
    });
    if (!orgMenu) return null;

    const [listings, offers, overrides, hiddenSectionIds, parentSectionIdOf] =
      await Promise.all([
        this.db.query.menuItem.findMany({
          columns: { id: true, catalogItemId: true, availableModes: true },
          where: and(
            inArray(menuItem.id, allMenuItemIds),
            eq(menuItem.menuId, orgMenu.id),
          ),
        }),
        this.db.query.offer.findMany({
          where: inArray(offer.menuItemId, allMenuItemIds),
          orderBy: [asc(offer.createdAt), asc(offer.id)],
        }),
        loadModifierOverrides(this.db, orgMenu.id),
        loadHiddenSectionIds(this.db, orgMenu.id),
        loadSectionParents(this.db, organizationId),
      ]);
    const catalogItemIds = [
      ...new Set(listings.map(({ catalogItemId }) => catalogItemId)),
    ];
    const [
      catalogItems,
      itemModifierGroups,
      itemAddOns,
      comboGroups,
      excludedModifiers,
    ] = await Promise.all([
      catalogItemIds.length > 0
        ? this.db.query.catalogItem.findMany({
            columns: { image: false },
            where: inArray(catalogItem.id, catalogItemIds),
          })
        : Promise.resolve([]),
      loadItemModifierGroups(this.db, catalogItemIds),
      loadAddOns(this.db, catalogItemIds),
      loadComboGroups(this.db, catalogItemIds),
      loadExcludedModifierIds(this.db, catalogItemIds),
    ]);
    const modifierRules = await loadModifierRules(this.db, [
      ...new Set(
        itemModifierGroups.flatMap(({ catalogModifierGroup }) =>
          catalogModifierGroup.modifiers.map(({ id }) => id),
        ),
      ),
    ]);

    const catalogItemOf = new Map(catalogItems.map((row) => [row.id, row]));
    const menuItemMap = new Map(
      listings.flatMap((listing) => {
        const content = listing.catalogItemId
          ? catalogItemOf.get(listing.catalogItemId)
          : undefined;
        if (!content) return [];
        return [
          [
            listing.id,
            {
              ...content,
              id: listing.id,
              catalogItemId: content.id,
              menuSectionId: content.catalogSectionId,
              availableModes: listing.availableModes,
              withdrawn:
                content.discontinued ||
                isSectionHidden(
                  parentSectionIdOf,
                  hiddenSectionIds,
                  content.catalogSectionId,
                ),
            },
          ] as const,
        ];
      }),
    );

    const groupsByCatalogItemId = new Map<string, StoreModifierGroup[]>();
    const modifierMap = new Map<string, StoreModifierEntry>();
    for (const {
      catalogItemId,
      catalogModifierGroup: group,
    } of itemModifierGroups) {
      const modifiers = group.modifiers.map((mod) => {
        const entry = storeModifierEntry(mod, overrides.get(mod.id), group);
        if (requestedModifierIds.has(mod.id)) modifierMap.set(mod.id, entry);
        return entry;
      });
      groupsByCatalogItemId.set(catalogItemId, [
        ...(groupsByCatalogItemId.get(catalogItemId) ?? []),
        { ...group, modifiers },
      ]);
    }
    const groupsByMenuItemId = new Map(
      [...menuItemMap].map(([id, item]) => [
        id,
        groupsByCatalogItemId.get(item.catalogItemId) ?? [],
      ]),
    );
    const excludedModifierIdsOf = new Map(
      [...menuItemMap].map(([id, item]) => [
        id,
        new Set(excludedModifiers.get(item.catalogItemId) ?? []),
      ]),
    );
    const catalogModifierIdsOf = (ids: Iterable<string | null | undefined>) =>
      new Set([...ids].filter((id): id is string => !!id));
    const modifierContext = (
      menuItemId: string,
      level: ServingTemperatureLevel | null,
      selections: Record<string, string[]>,
    ): ModifierContext => {
      const excludedModifierIds = excludedModifierIdsOf.get(menuItemId);
      return {
        level,
        excludedModifierIds,
        rules: modifierRules,
        offeredModifierIds: catalogModifierIdsOf(
          (groupsByMenuItemId.get(menuItemId) ?? []).flatMap(({ modifiers }) =>
            modifiers
              .filter(
                (mod) =>
                  mod.availability !== 'Discontinued' &&
                  allowsTemperature(mod, level) &&
                  !excludedModifierIds?.has(mod.catalogModifierId),
              )
              .map(({ catalogModifierId }) => catalogModifierId),
          ),
        ),
        selectedModifierIds: catalogModifierIdsOf(
          Object.values(selections)
            .flat()
            .map((id) => modifierMap.get(id)?.catalogModifierId),
        ),
      };
    };
    const offerMap = new Map<string, (typeof offers)[number]>();
    for (const o of offers)
      if (o.menuItemId && !offerMap.has(o.menuItemId))
        offerMap.set(o.menuItemId, o);

    const availabilityOf = (
      menuItemId: string,
    ): ItemAvailability | null | undefined =>
      menuItemMap.get(menuItemId)?.withdrawn
        ? 'Discontinued'
        : offerMap.get(menuItemId)?.availability;
    const listPriceOf = (menuItemId: string): string | null =>
      listPrice(offerMap.get(menuItemId), menuItemMap.get(menuItemId));

    type CatalogOption = {
      id: string;
      catalogItemId: string;
      catalogSectionId: string | null;
    };
    const comboGroupsOf = ({ catalogItemId }: { catalogItemId: string }) =>
      comboGroups.filter((group) => group.catalogItemId === catalogItemId);
    const addOnLinksOf = (parent: CatalogOption, item: CatalogOption) =>
      item.id === parent.id || comboGroupsOf(item).length > 0
        ? []
        : itemAddOns.filter(
            (link) =>
              link.catalogItemId === parent.catalogItemId &&
              isAddOnTarget(link, item),
          );
    const comboOptionOf = (
      parent: CatalogOption,
      item: CatalogOption,
      comboGroupId: string,
    ) => {
      if (comboGroupsOf(item).length > 0) return undefined;
      const group = comboGroupsOf(parent).find(({ id }) => id === comboGroupId);
      const choice = group && comboChoiceOf(group.choices, item);
      return (
        choice && {
          group,
          choice,
          price: listPriceOf(item.id),
        }
      );
    };

    return {
      addOnLinksOf,
      availabilityOf,
      comboGroupsOf,
      comboOptionOf,
      groupsByMenuItemId,
      listPriceOf,
      menuItemMap,
      modifierContext,
      modifierMap,
      offerMap,
      orgMenu,
      parentSectionIdOf,
    };
  }

  async resolveOrderItems(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    availableAt: Date | null = null,
    userId: string | null = null,
    {
      isAccepted = false,
      isMember = !!userId,
    }: { isAccepted?: boolean; isMember?: boolean } = {},
  ): Promise<ResolvedOrderItem[]> {
    const { limits, modifierLimits, resolveLines } = await this.itemPricer(
      organizationId,
      items,
      mode,
      availableAt,
      isMember,
      isAccepted,
    );
    const resolved = items.flatMap(resolveLines);
    if (limits.size)
      assertEligibleQuantities(
        limits,
        servingsByMenuItemId(resolved),
        userId
          ? await purchasedToday(this.db, organizationId, userId, [
              ...limits.keys(),
            ])
          : undefined,
      );
    if (modifierLimits.size)
      assertEligibleQuantities(
        modifierLimits,
        servingsByModifierId(resolved),
        userId
          ? await modifiersPurchasedToday(this.db, organizationId, userId, [
              ...modifierLimits.keys(),
            ])
          : undefined,
      );

    return resolved;
  }

  async resolveEachOrderItem(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    availableAt: Date | null,
    { combineLimits = false }: { combineLimits?: boolean } = {},
  ): Promise<(ResolvedOrderItem | HttpException)[]> {
    const resolved = await this.resolveEachOrderLines(
      organizationId,
      items,
      mode,
      availableAt,
      { combineLimits },
    );

    return resolved.map((lines) =>
      lines instanceof HttpException ? lines : lines[0],
    );
  }

  private async resolveEachOrderLines(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    availableAt: Date | null,
    {
      combineLimits = false,
      isMember = false,
    }: { combineLimits?: boolean; isMember?: boolean } = {},
  ): Promise<(ResolvedOrderItem[] | HttpException)[]> {
    const pricer = await this.itemPricer(
      organizationId,
      items,
      mode,
      availableAt,
      isMember,
    ).catch((error: unknown) => {
      if (isClientError(error)) return error;
      throw error;
    });
    if (pricer instanceof HttpException) return items.map(() => pricer);
    const accepted: ResolvedOrderItem[] = [];
    return items.map((item) => {
      try {
        const resolved = pricer.resolveLines(item);
        const counted = combineLimits ? [...accepted, ...resolved] : resolved;
        if (pricer.limits.size)
          assertEligibleQuantities(
            pricer.limits,
            servingsByMenuItemId(counted),
          );
        if (pricer.modifierLimits.size)
          assertEligibleQuantities(
            pricer.modifierLimits,
            servingsByModifierId(counted),
          );
        accepted.push(...resolved);
        return resolved;
      } catch (error) {
        if (isClientError(error)) return error;
        throw error;
      }
    });
  }

  async quoteOrderItems(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    userId: string | null = null,
    {
      isMember = !!userId,
      staffContext = null,
    }: { isMember?: boolean; staffContext?: StaffOrderContext | null } = {},
  ): Promise<OrderQuoteResponseDto> {
    const resolveLines = (requested: CreateOrderItemDto[]) =>
      requested.length
        ? this.resolveEachOrderLines(
            organizationId,
            requested,
            mode,
            availableAtFor(mode),
            { isMember },
          )
        : [];
    const regular = await resolveLines(
      items.map((item) => ({ ...item, prepaidQuantity: 0 })),
    );
    const usesPrepaidTickets = items.some((item) => item.prepaidQuantity);
    const priced = usesPrepaidTickets ? await resolveLines(items) : regular;
    const assigned = await assignPrepaidTickets(
      this.db,
      organizationId,
      userId,
      priced.flatMap((lines) => (lines instanceof HttpException ? [] : lines)),
    ).catch((error: unknown) => {
      if (isClientError(error)) return error;
      throw error;
    });

    // 券不夠時只有要用券的品項無法計價，其他品項的金額照樣顯示
    const lines =
      assigned instanceof HttpException
        ? priced.map((resolved, index) =>
            items[index].prepaidQuantity && Array.isArray(resolved)
              ? assigned
              : resolved,
          )
        : priced;
    const available = lines.flatMap((resolved) =>
      resolved instanceof HttpException ? [] : resolved,
    );
    const staffDiscount = staffContext
      ? await staffDiscountOf(
          this.db,
          organizationId,
          userId,
          available,
          staffContext,
        )
      : null;
    const staffMealDiscountOf = (resolved: ResolvedOrderItem[]) =>
      sumOrderItems(
        (staffDiscount?.items ?? []).flatMap(
          ({ id, orderQuantity, staffBenefitUnitPrice }) =>
            staffBenefitUnitPrice && resolved.some((line) => line.id === id)
              ? [{ orderQuantity, unitPrice: staffBenefitUnitPrice }]
              : [],
        ),
      );
    const totals = orderTotalsOf(
      staffDiscount?.items ?? available,
      assigned instanceof HttpException ? [] : assigned,
      staffDiscount,
    );

    const menuItemNames = await this.menuItemNamesOf(
      organizationId,
      items.flatMap(({ menuItemId }, index) =>
        [lines[index], regular[index]].some((l) => l instanceof HttpException)
          ? [menuItemId]
          : [],
      ),
    );

    return {
      items: lines.map((resolved, index) => {
        const [regularLine] = [regular[index]].flat();
        if (
          resolved instanceof HttpException ||
          regularLine instanceof HttpException
        )
          return {
            amount: null,
            menuItemName: menuItemNames.get(items[index].menuItemId) ?? null,
            prepaidDiscount: null,
            promotions: null,
            staffMealDiscount: null,
            unavailable: unavailableReasonOf(
              resolved instanceof HttpException
                ? resolved
                : (regularLine as HttpException),
            ),
            unitPrice: null,
          };

        const amount = sumOrderItems(resolved);
        const staffMealDiscount = staffMealDiscountOf(resolved);

        return {
          amount: (amount - staffMealDiscount).toFixed(2),
          menuItemName: null,
          prepaidDiscount: (sumOrderItems([regularLine]) - amount).toFixed(2),
          promotions: regularLine.promotions,
          staffMealDiscount: staffMealDiscount.toFixed(2),
          unavailable: null,
          unitPrice: regularLine.unitPrice,
        };
      }),
      ownCupCouponQuantity: totals.ownCupCouponQuantity,
      ownCupDiscount: totals.ownCupDiscount.toFixed(2),
      staffDiscount: staffDiscount?.discount.toFixed(2) ?? null,
      staffMealBlockedBy: staffDiscount?.mealBlockedBy ?? null,
      subtotal: totals.subtotal.toFixed(2),
      total: totals.total.toFixed(2),
    };
  }

  private async menuItemNamesOf(organizationId: string, menuItemIds: string[]) {
    if (!menuItemIds.length) return new Map<string, string>();

    const rows = await this.db
      .select({ id: menuItem.id, name: catalogItem.name })
      .from(menuItem)
      .innerJoin(menu, eq(menu.id, menuItem.menuId))
      .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
      .where(
        and(
          inArray(menuItem.id, menuItemIds),
          eq(menu.organizationId, organizationId),
        ),
      );
    return new Map(rows.map(({ id, name }) => [id, this.localName(name)]));
  }

  private async itemPricer(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    availableAt: Date | null,
    isMember: boolean,
    // 外送平台上已經成立的單：售完或下架也要照做，只確認對得到品項與選項
    isAccepted = false,
  ) {
    const orderedAt = new Date();
    const [catalog, packaging, promotions] = await Promise.all([
      this.loadCatalog(organizationId, items),
      this.db.query.takeawayPackaging.findFirst({
        columns: { id: true },
        where: eq(takeawayPackaging.organizationId, organizationId),
      }),
      loadActivePromotions(this.db, organizationId, {
        at: orderedAt,
        isMember,
      }),
    ]);
    if (!catalog) throw notFoundError('menuChanged');
    const hasTakeawayPackaging = !!packaging;
    const {
      addOnLinksOf,
      availabilityOf,
      comboGroupsOf,
      comboOptionOf,
      groupsByMenuItemId,
      listPriceOf,
      menuItemMap,
      modifierContext,
      modifierMap,
      offerMap,
      orgMenu,
      parentSectionIdOf,
    } = catalog;

    const priceCurrency = orgMenu.organization.currency;

    const outsideAvailableHours = new Set<string>();
    if (availableAt)
      for (const [menuItemId, o] of offerMap)
        if (!isWithinOpeningHours(o.availableHours, availableAt))
          outsideAvailableHours.add(menuItemId);

    const getMenuItem = (menuItemId: string) => {
      const item = menuItemMap.get(menuItemId);
      if (!item) throw badRequestError('menuChanged');
      if (isAccepted) return item;
      if (!item.availableModes.includes(mode))
        throw badRequestError('menuItemUnavailableForMode', {
          name: this.localName(item.name),
        });
      if (outsideAvailableHours.has(menuItemId))
        throw badRequestError('menuItemUnavailableAtTime', {
          name: this.localName(item.name),
        });
      if (isUnavailable(availabilityOf(menuItemId)))
        throw badRequestError('menuItemUnavailable', {
          name: this.localName(item.name),
        });
      return item;
    };

    const leadTimeOf = (menuItemId: string) =>
      offerMap.get(menuItemId)?.deliveryLeadTimeMinutes ?? 0;

    const optionsInvalid = (item: ReturnType<typeof getMenuItem>) =>
      badRequestError('menuItemOptionsInvalid', {
        name: this.localName(item.name),
      });

    const getOfferPrice = (item: ReturnType<typeof getMenuItem>): string => {
      const price = listPriceOf(item.id) ?? (isAccepted ? '0.00' : null);
      if (!price)
        throw badRequestError('menuItemUnavailable', {
          name: this.localName(item.name),
        });
      return price;
    };

    const applyPromotion = (
      item: ReturnType<typeof getMenuItem>,
      price: string,
    ): { price: string; promotions: OrderItemPromotionSnapshot[] } => {
      const best = bestPromotionFor(
        promotions,
        {
          catalogItemId: item.catalogItemId,
          sectionIds: sectionAncestry(parentSectionIdOf, item.menuSectionId),
        },
        {
          listPrice: Number(listPriceOf(item.id) ?? price),
          price: Number(price),
        },
      );
      if (!best) return { price, promotions: [] };

      return {
        price: best.price.toFixed(2),
        promotions: [
          {
            promotionId: best.promotion.id,
            promotionName: getName(best.promotion.name),
            menuItemId: item.id,
            discount: (Number(price) - best.price).toFixed(2),
          },
        ],
      };
    };

    const resolveServingTemperatureLevel = (
      item: ReturnType<typeof getMenuItem>,
      level: ServingTemperatureLevel | null | undefined,
    ): ServingTemperatureLevel | null => {
      if (item.servingTemperatures.length === 0) {
        if (level) throw optionsInvalid(item);
        return null;
      }
      if (!level) throw optionsInvalid(item);
      if (!servesTemperature(item, level)) throw optionsInvalid(item);
      return level;
    };

    // 不可調時忽略客人帶的值，一律以品項設定為準；再訂一次會帶回舊訂單的固定甜度
    const resolveSweetnessLevel = (
      item: ReturnType<typeof getMenuItem>,
      level: SweetnessLevel | null | undefined,
    ): SweetnessLevel | null => {
      if (item.sweetness !== 'Adjustable') return item.fixedSweetnessLevel;
      if (!level) throw optionsInvalid(item);
      return level;
    };

    const resolveModifierSnapshots = (
      item: ReturnType<typeof getMenuItem>,
      modifiersInput: Record<string, string[]>,
      servingTemperatureLevel: ServingTemperatureLevel | null,
    ): OrderItemModifierSnapshot[] => {
      const groups = groupsByMenuItemId.get(item.id) ?? [];
      const context = modifierContext(
        item.id,
        servingTemperatureLevel,
        modifiersInput,
      );

      for (const [groupId, modIds] of Object.entries(modifiersInput)) {
        if (modIds.length === 0) continue;
        if (!groups.some(({ id }) => id === groupId))
          throw optionsInvalid(item);
        if (new Set(modIds).size !== modIds.length) throw optionsInvalid(item);
      }

      for (const group of groups) {
        const count = modifiersInput[group.id]?.length ?? 0;
        if (
          count < requiredSelectionCount(group, mode, context) ||
          (group.maxSelectionCount != null && count > group.maxSelectionCount)
        )
          throw optionsInvalid(item);
      }

      return Object.entries(modifiersInput).flatMap(([groupId, modIds]) =>
        modIds.map((modId) => {
          const mod = modifierMap.get(modId);
          if (
            !mod ||
            mod.modifierGroupId !== groupId ||
            !allowsModifier(mod, context)
          )
            throw optionsInvalid(item);
          if (!isAccepted && !mod.availableModes.includes(mode))
            throw badRequestError('modifierUnavailableForMode', {
              name: this.localName(mod.displayName),
            });
          if (!isAccepted && isUnavailable(mod.availability))
            throw badRequestError('modifierUnavailable', {
              name: this.localName(mod.displayName),
            });
          return {
            modifierGroupId: mod.modifierGroupId,
            modifierGroupName: getName(mod.modifierGroup?.displayName),
            modifierId: mod.id,
            modifierName: getName(mod.displayName),
            priceAdjustment: mod.priceAdjustment,
            ...(mod.catalogModifier?.customerProvidedCup && {
              customerProvidedCup: true,
            }),
            ...(mod.catalogModifier?.cupSize && {
              cupSize: mod.catalogModifier.cupSize,
            }),
            ...(mod.catalogModifier?.cupSeal && {
              cupSeal: mod.catalogModifier.cupSeal,
            }),
          };
        }),
      );
    };

    const resolveOptionPrice = (
      parent: ReturnType<typeof getMenuItem>,
      item: ReturnType<typeof getMenuItem>,
      comboGroupId: string | null | undefined,
    ) => {
      if (!comboGroupId) {
        const links = addOnLinksOf(parent, item);
        if (!links.length) throw optionsInvalid(parent);
        const regularPrice = getOfferPrice(item);
        const { price, promotions } = applyPromotion(
          item,
          discountedAddOnPrice(links, item, regularPrice) ?? regularPrice,
        );
        return { basePrice: price, price, promotions };
      }

      const option = comboOptionOf(parent, item, comboGroupId);
      if (!option) throw optionsInvalid(parent);
      const { choice, group } = option;
      const price = option.price ?? (isAccepted ? '0.00' : null);
      if (price === null)
        throw badRequestError('menuItemUnavailable', {
          name: this.localName(item.name),
        });
      return {
        basePrice: price,
        combo: {
          comboGroupId: group.id,
          comboGroupName: getName(group.displayName),
          listPrice: Number(price).toFixed(2),
        },
        price: comboSurcharge(choice, group, price),
        promotions: [],
      };
    };

    const resolveAddOn = (
      parent: ReturnType<typeof getMenuItem>,
      addOn: CreateOrderItemAddOnDto,
      isPrepaid: boolean,
    ): {
      amount: number;
      isPrepaidOwnCup: boolean;
      menuSectionId: string | null;
      promotions: OrderItemPromotionSnapshot[];
      snapshot: OrderItemAddOnSnapshot;
    } => {
      const item = getMenuItem(addOn.menuItemId);
      const { basePrice, combo, price, promotions } = resolveOptionPrice(
        parent,
        item,
        addOn.comboGroupId,
      );
      const servingTemperatureLevel = resolveServingTemperatureLevel(
        item,
        addOn.servingTemperatureLevel,
      );
      const sweetnessLevel = resolveSweetnessLevel(item, addOn.sweetnessLevel);
      const selectedModifiers = resolveModifierSnapshots(
        item,
        addOn.modifiers,
        servingTemperatureLevel,
      );
      // 套餐選項的底價由套餐券付，加購的品項照常折
      const isCovered = isPrepaid && !!combo;
      const modifiers = isCovered
        ? selectedModifiers
        : discountOwnCup(selectedModifiers, Number(basePrice));
      const amount = Number(price) + sumModifierAdjustments(modifiers);
      const cupSeal = cupSealOf(
        mode,
        hasTakeawayPackaging,
        servingTemperatureLevel,
        modifiers,
      );
      return {
        amount,
        isPrepaidOwnCup: isCovered && usesOwnCup(modifiers),
        menuSectionId: item.menuSectionId,
        promotions,
        snapshot: {
          menuItemId: item.id,
          catalogItemId: item.catalogItemId,
          menuItemName: getName(item.name),
          unitPrice: combo ? amount.toFixed(2) : price,
          modifiers,
          servingTemperatureLevel,
          sweetnessLevel,
          ...(cupSeal && { cupSeal }),
          ...combo,
        },
      };
    };

    const resolveItem = (
      cartItem: CreateOrderItemDto,
      isPrepaid = false,
    ): ResolvedOrderItem => {
      const item = getMenuItem(cartItem.menuItemId);
      const servingTemperatureLevel = resolveServingTemperatureLevel(
        item,
        cartItem.servingTemperatureLevel,
      );
      const sweetnessLevel = resolveSweetnessLevel(
        item,
        cartItem.sweetnessLevel,
      );
      const regularPrice = getOfferPrice(item);
      const promoted = isPrepaid
        ? { price: regularPrice, promotions: [] }
        : applyPromotion(item, regularPrice);
      const itemPrice = Number(promoted.price);
      const selectedModifiers = resolveModifierSnapshots(
        item,
        cartItem.modifiers,
        servingTemperatureLevel,
      );
      const itemModifiers = isPrepaid
        ? selectedModifiers
        : discountOwnCup(selectedModifiers, itemPrice);
      const addOns = cartItem.addOns.map((addOn) =>
        resolveAddOn(item, addOn, isPrepaid),
      );
      const itemComboGroups = comboGroupsOf(item);
      for (const group of itemComboGroups) {
        const count = comboSelectionCount(cartItem.addOns, group);
        if (count < group.minSelectionCount || count > group.maxSelectionCount)
          throw optionsInvalid(item);
      }

      const unitPrice =
        (isPrepaid ? 0 : itemPrice) +
        sumModifierAdjustments(itemModifiers) +
        addOns.reduce((sum, { amount }) => sum + amount, 0);

      return {
        id: randomUUID(),
        leadTimeMinutes: itemLeadTimeMinutes(
          leadTimeOf,
          item.id,
          cartItem.addOns,
        ),
        menuItemId: item.id,
        catalogItemId: item.catalogItemId,
        menuItemName: getName(item.name),
        menuSectionIds: sectionAncestry(parentSectionIdOf, item.menuSectionId),
        comboMenuSectionIds: itemComboGroups.length
          ? addOns.flatMap(({ menuSectionId, snapshot }) =>
              snapshot.comboGroupId
                ? sectionAncestry(parentSectionIdOf, menuSectionId)
                : [],
            )
          : null,
        basePrice: itemPrice.toFixed(2),
        unitPrice: Math.max(0, unitPrice).toFixed(2),
        // 訂單成立當下的幣別快照；店家日後改幣別不影響已成立的訂單
        priceCurrency,
        promotions: [
          ...promoted.promotions,
          ...addOns.flatMap(({ promotions }) => promotions),
        ],
        orderQuantity: cartItem.quantity,
        prepaidOwnCupCount: isPrepaid
          ? Number(usesOwnCup(itemModifiers)) +
            addOns.filter(({ isPrepaidOwnCup }) => isPrepaidOwnCup).length
          : 0,
        prepaidUnitPrice: isPrepaid ? itemPrice.toFixed(2) : null,
        modifiers: itemModifiers,
        addOns: addOns.map(({ snapshot }) => snapshot),
        cupSeal: cupSealOf(
          mode,
          hasTakeawayPackaging,
          servingTemperatureLevel,
          itemModifiers,
        ),
        servingTemperatureLevel,
        sweetnessLevel,
      };
    };

    const resolveLines = (
      cartItem: CreateOrderItemDto,
    ): ResolvedOrderItem[] => {
      const prepaidQuantity = cartItem.prepaidQuantity ?? 0;
      if (prepaidQuantity > cartItem.quantity)
        throw badRequestError('prepaidQuantityInvalid');

      const quantity = cartItem.quantity - prepaidQuantity;

      return [
        ...(prepaidQuantity
          ? [resolveItem({ ...cartItem, quantity: prepaidQuantity }, true)]
          : []),
        ...(quantity ? [resolveItem({ ...cartItem, quantity })] : []),
      ];
    };

    const limits = new Map<string, EligibleQuantityLimit>();
    for (const [menuItemId, { eligibleQuantity }] of offerMap)
      if (eligibleQuantity && !isAccepted)
        limits.set(menuItemId, {
          maxValue: eligibleQuantity.maxValue,
          name: this.localName(menuItemMap.get(menuItemId)?.name),
        });
    const modifierLimits = new Map<string, EligibleQuantityLimit>();
    for (const [modifierId, { displayName, eligibleQuantity }] of modifierMap)
      if (eligibleQuantity && !isAccepted)
        modifierLimits.set(modifierId, {
          maxValue: eligibleQuantity.maxValue,
          name: this.localName(displayName),
        });

    return { limits, modifierLimits, resolveLines };
  }

  async assertMemberEligibleQuantities(
    tx: Pick<DrizzleDB, 'execute' | 'select'>,
    organizationId: string,
    items: ResolvedOrderItem[],
    userId: string,
  ): Promise<void> {
    const servings = servingsByMenuItemId(items);
    const offers = await tx
      .select({
        eligibleQuantity: offer.eligibleQuantity,
        menuItemId: offer.menuItemId,
        name: catalogItem.name,
      })
      .from(offer)
      .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
      .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
      .where(inArray(offer.menuItemId, [...servings.keys()]))
      .orderBy(asc(offer.createdAt), asc(offer.id));

    const limits = new Map<string, EligibleQuantityLimit>();
    const seen = new Set<string>();
    for (const { eligibleQuantity, menuItemId, name } of offers) {
      if (!menuItemId || seen.has(menuItemId)) continue;
      seen.add(menuItemId);
      if (eligibleQuantity)
        limits.set(menuItemId, {
          maxValue: eligibleQuantity.maxValue,
          name: this.localName(name),
        });
    }
    if (limits.size)
      assertEligibleQuantities(
        limits,
        servings,
        await purchasedToday(tx, organizationId, userId, [...limits.keys()]),
      );

    const modifierServings = servingsByModifierId(items);
    if (!modifierServings.size) return;
    // 快照的選項 id 是目錄 id，限購數量在本店的覆寫列上
    const modifiers = await tx
      .select({
        displayName: catalogModifier.displayName,
        eligibleQuantity: modifier.eligibleQuantity,
        id: catalogModifier.id,
      })
      .from(modifier)
      .innerJoin(menu, eq(menu.id, modifier.menuId))
      .innerJoin(
        catalogModifier,
        eq(catalogModifier.id, modifier.catalogModifierId),
      )
      .where(
        and(
          eq(menu.organizationId, organizationId),
          inArray(catalogModifier.id, [...modifierServings.keys()]),
        ),
      );
    const modifierLimits = new Map<string, EligibleQuantityLimit>();
    for (const { displayName, eligibleQuantity, id } of modifiers)
      if (eligibleQuantity)
        modifierLimits.set(id, {
          maxValue: eligibleQuantity.maxValue,
          name: this.localName(displayName),
        });
    if (!modifierLimits.size) return;

    assertEligibleQuantities(
      modifierLimits,
      modifierServings,
      await modifiersPurchasedToday(tx, organizationId, userId, [
        ...modifierLimits.keys(),
      ]),
    );
  }

  async reconcileCustomizations(
    organizationId: string,
    items: Customization[],
    mode: OrderMode,
  ): Promise<FrequentItemDto[]> {
    const catalog =
      items.length > 0 ? await this.loadCatalog(organizationId, items) : null;
    if (!catalog) return [];
    const {
      addOnLinksOf,
      availabilityOf,
      comboGroupsOf,
      comboOptionOf,
      groupsByMenuItemId,
      menuItemMap,
      modifierContext,
      modifierMap,
      listPriceOf,
    } = catalog;

    const listedItem = (menuItemId: string) => {
      const item = menuItemMap.get(menuItemId);
      return item?.availableModes.includes(mode) && listPriceOf(menuItemId)
        ? item
        : undefined;
    };

    return items.flatMap((input) => {
      const item = listedItem(input.menuItemId);
      if (!item || availabilityOf(item.id) === 'Discontinued') return [];

      let changed = false;

      const keepModifiers = (
        target: { id: string },
        selections: Record<string, string[]>,
        level: ServingTemperatureLevel | null,
      ) => {
        const groups = groupsByMenuItemId.get(target.id) ?? [];
        const countOf = (ids: Record<string, string[]>) =>
          Object.values(ids).flat().length;
        const keepAllowed = (current: Record<string, string[]>) => {
          const context = modifierContext(target.id, level, current);
          return Object.fromEntries(
            groups.map((group) => {
              const ids = (current[group.id] ?? []).filter((id) => {
                const mod = modifierMap.get(id);
                return (
                  mod?.modifierGroupId === group.id &&
                  mod.availableModes.includes(mode) &&
                  !isUnavailable(mod.availability) &&
                  allowsModifier(mod, context)
                );
              });
              return [
                group.id,
                group.maxSelectionCount != null &&
                ids.length > group.maxSelectionCount
                  ? []
                  : ids,
              ];
            }),
          );
        };
        let allowed = keepAllowed(selections);
        let next = keepAllowed(allowed);
        while (countOf(next) < countOf(allowed)) {
          allowed = next;
          next = keepAllowed(allowed);
        }

        const context = modifierContext(target.id, level, allowed);
        const kept: Record<string, string[]> = {};
        for (const group of groups) {
          const ids = allowed[group.id];
          if (ids.length < requiredSelectionCount(group, mode, context))
            changed = true;
          if (ids.length > 0) kept[group.id] = ids;
        }
        if (countOf(kept) !== countOf(selections)) changed = true;
        return kept;
      };

      const keepTemperature = (
        target: typeof item,
        level: ServingTemperatureLevel | null | undefined,
      ) => {
        if (level && servesTemperature(target, level)) return level;
        if (level || target.servingTemperatures.length > 0) changed = true;
        return null;
      };

      const keepSweetness = (
        target: typeof item,
        level: SweetnessLevel | null | undefined,
      ) => {
        if (target.sweetness !== 'Adjustable')
          return target.fixedSweetnessLevel;
        if (!level) changed = true;
        return level ?? null;
      };

      const isOption = (
        addOnItem: typeof item,
        comboGroupId: string | null | undefined,
      ) =>
        comboGroupId
          ? !!comboOptionOf(item, addOnItem, comboGroupId)?.price
          : addOnLinksOf(item, addOnItem).length > 0;

      const listedAddOns = input.addOns.flatMap((addOn) => {
        const addOnItem = listedItem(addOn.menuItemId);
        if (
          !addOnItem ||
          isUnavailable(availabilityOf(addOnItem.id)) ||
          !isOption(addOnItem, addOn.comboGroupId)
        ) {
          changed = true;
          return [];
        }
        const servingTemperatureLevel = keepTemperature(
          addOnItem,
          addOn.servingTemperatureLevel,
        );
        return [
          {
            ...(addOn.comboGroupId && { comboGroupId: addOn.comboGroupId }),
            menuItemId: addOnItem.id,
            modifiers: keepModifiers(
              addOnItem,
              addOn.modifiers,
              servingTemperatureLevel,
            ),
            servingTemperatureLevel,
            sweetnessLevel: keepSweetness(addOnItem, addOn.sweetnessLevel),
          },
        ];
      });
      const overfilledGroupIds = new Set<string>();
      for (const group of comboGroupsOf(item)) {
        const count = comboSelectionCount(listedAddOns, group);
        if (count > group.maxSelectionCount) overfilledGroupIds.add(group.id);
        if (count < group.minSelectionCount || count > group.maxSelectionCount)
          changed = true;
      }
      const addOns = listedAddOns.filter(
        ({ comboGroupId }) =>
          !comboGroupId || !overfilledGroupIds.has(comboGroupId),
      );
      const servingTemperatureLevel = keepTemperature(
        item,
        input.servingTemperatureLevel,
      );
      const modifiers = keepModifiers(
        item,
        input.modifiers,
        servingTemperatureLevel,
      );
      const sweetnessLevel = keepSweetness(item, input.sweetnessLevel);

      return [
        {
          menuItemId: item.id,
          modifiers,
          addOns,
          servingTemperatureLevel,
          sweetnessLevel,
          customizationChanged: changed,
          soldOut: availabilityOf(item.id) === 'SoldOut',
        },
      ];
    });
  }
}
