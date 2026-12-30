import {
  SERVING_TEMPERATURE_LEVEL_NAMES,
  SERVING_TEMPERATURE_OF_LEVEL,
} from '../common/constants/serving-temperature.js';
import { SWEETNESS_LEVEL_NAMES } from '../common/constants/sweetness.js';
import { isWithinOpeningHours } from '../common/utils/opening-hours.js';
import {
  type ServingTemperature,
  servingTemperatureLevelEnum,
  sweetnessLevelEnum,
} from '../db/schema/enums.js';
import type { OrderMenuResponseDto } from '../menus/dto/order-menu-response.dto.js';

import {
  addOnCode,
  comboCode,
  modifierCode,
  sweetnessCode,
  temperatureCode,
} from './delivery-platform-codes.js';

export interface DeliveryMenuEntry {
  code: string;
  description: string | null;
  groups: DeliveryMenuGroup[];
  imageUrl: string | null;
  isAvailable: boolean;
  price: number;
  title: string;
}

export interface DeliveryMenuGroup {
  id: string;
  max: number;
  min: number;
  options: DeliveryMenuEntry[];
  title: string;
}

export interface DeliveryMenu {
  categories: { id: string; items: DeliveryMenuEntry[]; title: string }[];
  // 有必選的選項沒辦法在平台上選，只能不列的品項
  omitted: string[];
}

type Item = OrderMenuResponseDto['sections'][number]['menuItems'][number];
type OptionItem =
  | Item['addOns'][number]['menuItems'][number]
  | Item['comboGroups'][number]['menuItems'][number];
type ModifierGroup = Item['modifierGroups'][number];
type Modifier = ModifierGroup['modifiers'][number];

const MODE = 'pickup';

class UnorderableError extends Error {}

const imageUrlOf = (url: string | null) =>
  url?.startsWith('https://') ? url : null;

const optionOf = (
  code: string,
  title: string,
  rest: Partial<DeliveryMenuEntry> = {},
): DeliveryMenuEntry => ({
  code,
  description: null,
  groups: [],
  imageUrl: null,
  isAvailable: true,
  price: 0,
  title,
  ...rest,
});

const canChoose = ({ min, options }: DeliveryMenuGroup) =>
  options.filter(({ isAvailable }) => isAvailable).length >= min;

const priceOf = ({ offers }: Pick<Item, 'offers'>): number | null =>
  offers[0]?.price ? Number(offers[0].price) : null;

const isServed = ({ offers }: Pick<Item, 'offers'>, now: Date): boolean =>
  offers[0]?.availability !== 'SoldOut' &&
  (!offers[0]?.availableHours ||
    isWithinOpeningHours(offers[0].availableHours, now));

const isAllowedOn = (
  { excludedModifierIds }: Pick<Item, 'excludedModifierIds'>,
  { id, requiredModifiersMissing, servingTemperatures }: Modifier,
  temperature: ServingTemperature | null,
) =>
  !excludedModifierIds.includes(id) &&
  !requiredModifiersMissing &&
  (!temperature ||
    !servingTemperatures ||
    servingTemperatures.includes(temperature));

// 平台表達不了「先選 A 才能選 B」與「A、B 不能一起選」，也收不了自備杯：不列這些選項，
// 客人才不會送出店裡做不了的單
const expressible = (groups: ModifierGroup[]): Set<string> => {
  const kept = new Map<string, ModifierGroup>();
  for (const group of groups)
    for (const modifier of group.modifiers) {
      const conflicts = modifier.excludesModifierIds.some((id) => {
        const other = kept.get(id);
        return other && !(other === group && group.maxSelectionCount === 1);
      });
      if (
        modifier.ownCupDiscount === null &&
        !modifier.requiresModifierIds.length &&
        !conflicts
      )
        kept.set(modifier.id, group);
    }

  return new Set(kept.keys());
};

const customizationGroupsOf = (item: Item | OptionItem) => {
  const { modifierGroups, servingTemperatures } = item;
  const keptIds = expressible(modifierGroups);

  const toGroup = (
    group: ModifierGroup,
    temperature: ServingTemperature | null,
  ): DeliveryMenuGroup[] => {
    const { maxSelectionCount, minSelectionCount, modifiers } = group;
    const offered = modifiers.filter(
      (modifier) =>
        modifier.availableModes.includes(MODE) &&
        isAllowedOn(item, modifier, temperature),
    );
    if (modifiers.length && !offered.length) return [];

    const kept = offered.filter(({ id }) => keptIds.has(id));
    if (kept.length < minSelectionCount) throw new UnorderableError();
    if (!kept.length) return [];

    return [
      {
        id: [item.id, group.id, temperature].filter(Boolean).join('.'),
        max: Math.min(maxSelectionCount ?? kept.length, kept.length),
        min: minSelectionCount,
        options: kept.map((modifier) =>
          optionOf(modifierCode(modifier.id), modifier.displayName, {
            imageUrl: imageUrlOf(modifier.imageUrl),
            isAvailable: modifier.availability !== 'SoldOut',
            price: Math.max(0, Number(modifier.priceAdjustment ?? 0)),
          }),
        ),
        title: group.displayName,
      },
    ];
  };

  // 只有冰或只有熱才能選的選項放在溫度底下，選了那個溫度才會出現
  const dependsOnTemperature = ({ modifiers }: ModifierGroup) =>
    servingTemperatures.length > 1 &&
    modifiers.some(
      ({ servingTemperatures: allowed }) =>
        allowed && !servingTemperatures.every((each) => allowed.includes(each)),
    );
  const onlyTemperature =
    servingTemperatures.length === 1 ? servingTemperatures[0] : null;

  const temperatureGroup: DeliveryMenuGroup = {
    id: `${item.id}.temperature`,
    max: 1,
    min: 1,
    options: servingTemperatureLevelEnum.enumValues
      .filter((level) =>
        servingTemperatures.includes(SERVING_TEMPERATURE_OF_LEVEL[level]),
      )
      .map((level) => {
        const groups = modifierGroups
          .filter(dependsOnTemperature)
          .flatMap((group) =>
            toGroup(group, SERVING_TEMPERATURE_OF_LEVEL[level]),
          );

        return optionOf(
          temperatureCode(level, item.id),
          SERVING_TEMPERATURE_LEVEL_NAMES[level],
          { groups, isAvailable: groups.every(canChoose) },
        );
      }),
    title: '溫度',
  };
  const sweetnessGroup: DeliveryMenuGroup = {
    id: `${item.id}.sweetness`,
    max: 1,
    min: 1,
    options: sweetnessLevelEnum.enumValues.map((level) =>
      optionOf(sweetnessCode(level), SWEETNESS_LEVEL_NAMES[level]),
    ),
    title: '甜度',
  };

  return [
    ...(servingTemperatures.length ? [temperatureGroup] : []),
    ...(item.sweetness === 'Adjustable' ? [sweetnessGroup] : []),
    ...modifierGroups
      .filter((group) => !dependsOnTemperature(group))
      .flatMap((group) => toGroup(group, onlyTemperature)),
  ];
};

const optionItemEntry = (
  item: OptionItem,
  code: string,
  price: number | null,
  now: Date,
): DeliveryMenuEntry[] => {
  if (price === null || !item.availableModes.includes(MODE)) return [];

  try {
    const groups = customizationGroupsOf(item);

    return [
      optionOf(code, item.name, {
        groups,
        imageUrl: imageUrlOf(item.imageUrl),
        isAvailable: isServed(item, now) && groups.every(canChoose),
        price,
      }),
    ];
  } catch (error) {
    if (error instanceof UnorderableError) return [];
    throw error;
  }
};

const comboGroupsOf = (item: Item, now: Date): DeliveryMenuGroup[] =>
  item.comboGroups.map((group) => {
    const options = group.menuItems.flatMap((choice) =>
      optionItemEntry(
        choice,
        comboCode(group.id, choice.id),
        Number(choice.surcharge),
        now,
      ),
    );
    if (options.length < group.minSelectionCount) throw new UnorderableError();

    return {
      id: `${item.id}.${group.id}`,
      max: Math.min(group.maxSelectionCount, options.length),
      min: group.minSelectionCount,
      options,
      title: group.displayName,
    };
  });

const addOnGroupsOf = (item: Item, now: Date): DeliveryMenuGroup[] => {
  const byCode = new Map(
    item.addOns
      .flatMap(({ menuItems }) => menuItems)
      .flatMap((addOn) =>
        optionItemEntry(
          addOn,
          addOnCode(addOn.id),
          addOn.addOnPrice ? Number(addOn.addOnPrice) : priceOf(addOn),
          now,
        ),
      )
      .map((entry) => [entry.code, entry]),
  );
  if (!byCode.size) return [];

  return [
    {
      id: `${item.id}.addOns`,
      max: byCode.size,
      min: 0,
      options: [...byCode.values()],
      title: '加購',
    },
  ];
};

const itemEntry = (item: Item, now: Date): DeliveryMenuEntry | null => {
  const price = priceOf(item);
  if (price === null || !item.availableModes.includes(MODE)) return null;

  const groups = [
    ...comboGroupsOf(item, now),
    ...customizationGroupsOf(item),
    ...addOnGroupsOf(item, now),
  ].filter(({ options }) => options.length);

  return optionOf(item.id, item.name, {
    description: item.description,
    groups,
    imageUrl: imageUrlOf(item.imageUrl),
    isAvailable: isServed(item, now) && groups.every(canChoose),
    price,
  });
};

export const toDeliveryMenu = (
  { sections }: Pick<OrderMenuResponseDto, 'sections'>,
  now: Date,
): DeliveryMenu => {
  const omitted: string[] = [];
  const categories = sections
    .map(({ id, menuItems, name }) => ({
      id,
      items: menuItems.flatMap((item) => {
        try {
          return itemEntry(item, now) ?? [];
        } catch (error) {
          if (!(error instanceof UnorderableError)) throw error;
          omitted.push(item.name);
          return [];
        }
      }),
      title: name,
    }))
    .filter(({ items }) => items.length);

  return { categories, omitted };
};

export interface FlatDeliveryMenu {
  groups: Map<string, DeliveryMenuGroup>;
  items: Map<string, DeliveryMenuEntry>;
  options: Map<string, DeliveryMenuEntry>;
}

// 同一個代碼在各處的內容都相同，只有加購價依它加在哪個品項而不同（由所在的群組決定）
export const flattenDeliveryMenu = ({
  categories,
}: Pick<DeliveryMenu, 'categories'>): FlatDeliveryMenu => {
  const flat: FlatDeliveryMenu = {
    groups: new Map(),
    items: new Map(),
    options: new Map(),
  };
  const addGroups = (groups: DeliveryMenuGroup[]) => {
    for (const group of groups) {
      if (flat.groups.has(group.id)) continue;
      flat.groups.set(group.id, group);
      for (const option of group.options) {
        if (!flat.options.has(option.code))
          flat.options.set(option.code, option);
        addGroups(option.groups);
      }
    }
  };
  for (const { items } of categories)
    for (const item of items) {
      flat.items.set(item.code, item);
      addGroups(item.groups);
    }

  return flat;
};

export const unavailableCodesOf = ({
  items,
  options,
}: FlatDeliveryMenu): string[] =>
  [...items.values(), ...options.values()]
    .filter(({ isAvailable }) => !isAvailable)
    .map(({ code }) => code)
    .sort();
