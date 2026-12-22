import { randomUUID } from 'crypto';

import { HttpException, Inject, Injectable } from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';

import { OWN_CUP_DISCOUNT } from '../common/constants/own-cup.js';
import {
  DEFAULT_CUP_SEAL,
  SERVING_TEMPERATURE_OF_LEVEL,
} from '../common/constants/serving-temperature.js';
import { platformDateString } from '../common/constants/timezone.js';
import { toLanguage } from '../common/utils/language.js';
import { isWithinOpeningHours } from '../common/utils/opening-hours.js';
import { sumOrderItems } from '../common/utils/order-items.js';

import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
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
  type SweetnessLevel,
} from '../db/schema/enums.js';
import type {
  ItemAvailability,
  ModifierGroup,
  PriceSpecification,
} from '../db/schema/menus.js';
import { takeawayPackaging } from '../db/schema/inventory.js';
import { menu, menuItem, modifier, offer } from '../db/schema/menus.js';
import type {
  OrderItemAddOnSnapshot,
  OrderItemModifierSnapshot,
  OrderMode,
} from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { WithImageRef } from '../images/image-url.js';
import { localize } from '../menus/menus-public.service.js';
import type { ModifierRules } from '../menus/modifier-rules.js';
import {
  isSectionHidden,
  loadAddOns,
  loadExcludedModifierIds,
  loadHiddenSectionIds,
  loadItemModifierGroups,
  loadModifierOverrides,
  loadModifierRules,
  loadSectionParents,
  storeModifier,
  type StoreModifierOverride,
} from '../menus/store-catalog-reads.js';

import type {
  CreateOrderItemAddOnDto,
  CreateOrderItemDto,
} from './dto/create-order.dto.js';
import type { FrequentItemDto } from './dto/frequent-items.dto.js';
import type { OrderItemPriceDto } from './dto/order-quote.dto.js';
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
import { itemLeadTimeMinutes } from './prep-estimate.js';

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

// 店面判斷促銷是否進行中用同一個格式，改這裡要一起改
const PROMO_DATE_PATTERN =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/;

const platformDateOf = (value: string): string | null => {
  if (!PROMO_DATE_PATTERN.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : platformDateString(date);
};

const activePromoPrice = (
  priceSpecification: PriceSpecification | null | undefined,
  at: Date,
): string | null => {
  if (!priceSpecification) return null;

  const { price, validFrom, validThrough } = priceSpecification;
  const today = platformDateString(at);

  if (validFrom) {
    const firstDay = platformDateOf(validFrom);
    if (!firstDay || today < firstDay) return null;
  }
  if (validThrough) {
    const lastDay = platformDateOf(validThrough);
    if (!lastDay || today > lastDay) return null;
  }

  return price || null;
};

type PricedRow = {
  price?: string | null;
  suggestedPrice?: string | null;
  priceSpecification: PriceSpecification | null;
};

// 門市價格沒填時退回品牌建議價；促銷價各自優先於同一層的原價
const storePrice = (
  offerRow: PricedRow | undefined,
  catalogRow: PricedRow | undefined,
  at: Date,
): string | null =>
  activePromoPrice(offerRow?.priceSpecification, at) ??
  offerRow?.price ??
  activePromoPrice(catalogRow?.priceSpecification, at) ??
  catalogRow?.suggestedPrice ??
  null;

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

type StoreAddOn = {
  catalogItemId: string;
  addOnCatalogItemId: string | null;
  addOnCatalogSectionId: string | null;
};

const isAddOnOf = (
  links: StoreAddOn[],
  parent: { id: string; catalogItemId: string },
  item: { id: string; catalogItemId: string; menuSectionId: string | null },
) =>
  item.id !== parent.id &&
  links.some(
    (link) =>
      link.catalogItemId === parent.catalogItemId &&
      (link.addOnCatalogItemId === item.catalogItemId ||
        (!!item.menuSectionId &&
          link.addOnCatalogSectionId === item.menuSectionId)),
  );

const requiredSelectionCount = (
  {
    minSelectionCount,
    modifiers,
  }: Pick<ModifierGroup, 'minSelectionCount'> & {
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
  mode === 'dineIn' ||
  !servingTemperatureLevel ||
  modifiers.some((mod) => mod.customerProvidedCup)
    ? null
    : (modifiers.find((mod) => mod.cupSeal)?.cupSeal ??
      (hasTakeawayPackaging ? DEFAULT_CUP_SEAL : null));

type Customization = Omit<CreateOrderItemDto, 'quantity'>;

const storeModifierEntry = (
  { imageRef: _imageRef, ...catalogRow }: WithImageRef<CatalogModifier>,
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
  catalogItemId: string;
  cupSeal: CupSeal | null;
  leadTimeMinutes: number;
  menuItemId: string;
  menuItemName: string;
  menuSectionIds: string[];
  modifiers: OrderItemModifierSnapshot[];
  orderQuantity: number;
  priceCurrency: string;
  servingTemperatureLevel: ServingTemperatureLevel | null;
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
            isNotNull(menuItem.catalogItemId),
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
      ...new Set(
        listings.flatMap(({ catalogItemId }) =>
          catalogItemId ? [catalogItemId] : [],
        ),
      ),
    ];
    const [catalogItems, itemModifierGroups, itemAddOns, excludedModifiers] =
      await Promise.all([
        catalogItemIds.length > 0
          ? this.db.query.catalogItem.findMany({
              columns: { image: false },
              where: inArray(catalogItem.id, catalogItemIds),
            })
          : Promise.resolve([]),
        loadItemModifierGroups(this.db, catalogItemIds),
        loadAddOns(this.db, catalogItemIds),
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
    const priceOf = (menuItemId: string, at: Date): string | null => {
      return storePrice(
        offerMap.get(menuItemId),
        menuItemMap.get(menuItemId),
        at,
      );
    };

    return {
      availabilityOf,
      groupsByMenuItemId,
      itemAddOns,
      menuItemMap,
      modifierContext,
      modifierMap,
      offerMap,
      orgMenu,
      parentSectionIdOf,
      priceOf,
    };
  }

  async resolveOrderItems(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    availableAt: Date | null = null,
    userId: string | null = null,
  ): Promise<ResolvedOrderItem[]> {
    const { limits, modifierLimits, resolveItem } = await this.itemPricer(
      organizationId,
      items,
      mode,
      availableAt,
    );
    const resolved = items.map(resolveItem);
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
    const pricer = await this.itemPricer(
      organizationId,
      items,
      mode,
      availableAt,
    ).catch((error: unknown) => {
      if (isClientError(error)) return error;
      throw error;
    });
    if (pricer instanceof HttpException) return items.map(() => pricer);
    const accepted: ResolvedOrderItem[] = [];
    return items.map((item) => {
      try {
        const resolved = pricer.resolveItem(item);
        const counted = combineLimits ? [...accepted, resolved] : [resolved];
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
        accepted.push(resolved);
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
  ): Promise<{ items: OrderItemPriceDto[]; subtotal: string }> {
    const resolved = items.length
      ? await this.resolveEachOrderItem(
          organizationId,
          items,
          mode,
          availableAtFor(mode),
        )
      : [];
    return {
      items: resolved.map((item) =>
        item instanceof HttpException
          ? {
              amount: null,
              unavailable: unavailableReasonOf(item),
              unitPrice: null,
            }
          : {
              amount: sumOrderItems([item]).toFixed(2),
              unavailable: null,
              unitPrice: item.unitPrice,
            },
      ),
      subtotal: Math.round(
        sumOrderItems(
          resolved.filter(
            (item): item is ResolvedOrderItem =>
              !(item instanceof HttpException),
          ),
        ),
      ).toFixed(2),
    };
  }

  private async itemPricer(
    organizationId: string,
    items: CreateOrderItemDto[],
    mode: OrderMode,
    availableAt: Date | null,
  ) {
    const [catalog, packaging] = await Promise.all([
      this.loadCatalog(organizationId, items),
      this.db.query.takeawayPackaging.findFirst({
        columns: { id: true },
        where: eq(takeawayPackaging.organizationId, organizationId),
      }),
    ]);
    if (!catalog) throw notFoundError('menuChanged');
    const hasTakeawayPackaging = !!packaging;
    const {
      availabilityOf,
      groupsByMenuItemId,
      itemAddOns,
      menuItemMap,
      modifierContext,
      modifierMap,
      offerMap,
      orgMenu,
      parentSectionIdOf,
      priceOf,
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

    const orderedAt = new Date();

    const optionsInvalid = (item: ReturnType<typeof getMenuItem>) =>
      badRequestError('menuItemOptionsInvalid', {
        name: this.localName(item.name),
      });

    const getOfferPrice = (item: ReturnType<typeof getMenuItem>): string => {
      const price = priceOf(item.id, orderedAt);
      if (!price)
        throw badRequestError('menuItemUnavailable', {
          name: this.localName(item.name),
        });
      return price;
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
          if (!mod.availableModes.includes(mode))
            throw badRequestError('modifierUnavailableForMode', {
              name: this.localName(mod.displayName),
            });
          if (isUnavailable(mod.availability))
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

    const resolveAddOnSnapshot = (
      parent: ReturnType<typeof getMenuItem>,
      addOn: CreateOrderItemAddOnDto,
    ): OrderItemAddOnSnapshot => {
      const item = getMenuItem(addOn.menuItemId);
      if (!isAddOnOf(itemAddOns, parent, item)) throw optionsInvalid(parent);
      const servingTemperatureLevel = resolveServingTemperatureLevel(
        item,
        addOn.servingTemperatureLevel,
      );
      const sweetnessLevel = resolveSweetnessLevel(item, addOn.sweetnessLevel);
      const unitPrice = getOfferPrice(item);
      const modifiers = discountOwnCup(
        resolveModifierSnapshots(
          item,
          addOn.modifiers,
          servingTemperatureLevel,
        ),
        Number(unitPrice),
      );
      const cupSeal = cupSealOf(
        mode,
        hasTakeawayPackaging,
        servingTemperatureLevel,
        modifiers,
      );
      return {
        menuItemId: item.id,
        catalogItemId: item.catalogItemId,
        menuItemName: getName(item.name),
        unitPrice,
        modifiers,
        servingTemperatureLevel,
        sweetnessLevel,
        ...(cupSeal && { cupSeal }),
      };
    };

    const resolveItem = (cartItem: CreateOrderItemDto): ResolvedOrderItem => {
      const item = getMenuItem(cartItem.menuItemId);
      const servingTemperatureLevel = resolveServingTemperatureLevel(
        item,
        cartItem.servingTemperatureLevel,
      );
      const sweetnessLevel = resolveSweetnessLevel(
        item,
        cartItem.sweetnessLevel,
      );
      const itemPrice = Number(getOfferPrice(item));
      const itemModifiers = discountOwnCup(
        resolveModifierSnapshots(
          item,
          cartItem.modifiers,
          servingTemperatureLevel,
        ),
        itemPrice,
      );
      const addOns = cartItem.addOns.map((addOn) =>
        resolveAddOnSnapshot(item, addOn),
      );

      const unitPrice =
        itemPrice +
        sumModifierAdjustments(itemModifiers) +
        addOns.reduce(
          (sum, addOn) =>
            sum +
            Number(addOn.unitPrice) +
            sumModifierAdjustments(addOn.modifiers),
          0,
        );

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
        unitPrice: Math.max(0, unitPrice).toFixed(2),
        // 訂單成立當下的幣別快照；店家日後改幣別不影響已成立的訂單
        priceCurrency,
        orderQuantity: cartItem.quantity,
        modifiers: itemModifiers,
        addOns,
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

    const limits = new Map<string, EligibleQuantityLimit>();
    for (const [menuItemId, { eligibleQuantity }] of offerMap)
      if (eligibleQuantity)
        limits.set(menuItemId, {
          maxValue: eligibleQuantity.maxValue,
          name: this.localName(menuItemMap.get(menuItemId)?.name),
        });
    const modifierLimits = new Map<string, EligibleQuantityLimit>();
    for (const [modifierId, { displayName, eligibleQuantity }] of modifierMap)
      if (eligibleQuantity)
        modifierLimits.set(modifierId, {
          maxValue: eligibleQuantity.maxValue,
          name: this.localName(displayName),
        });

    return { limits, modifierLimits, resolveItem };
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
      availabilityOf,
      groupsByMenuItemId,
      itemAddOns,
      menuItemMap,
      modifierContext,
      modifierMap,
      priceOf,
    } = catalog;

    const now = new Date();
    const listedItem = (menuItemId: string) => {
      const item = menuItemMap.get(menuItemId);
      return item?.availableModes.includes(mode) && priceOf(menuItemId, now)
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

      const addOns = input.addOns.flatMap((addOn) => {
        const addOnItem = listedItem(addOn.menuItemId);
        if (
          !addOnItem ||
          isUnavailable(availabilityOf(addOnItem.id)) ||
          !isAddOnOf(itemAddOns, item, addOnItem)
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
