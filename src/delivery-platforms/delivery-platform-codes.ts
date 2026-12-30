import {
  servingTemperatureLevelEnum,
  sweetnessLevelEnum,
  type ServingTemperatureLevel,
  type SweetnessLevel,
} from '../db/schema/enums.js';
import type { CreateOrderItemDto } from '../orders/dto/create-order.dto.js';

import {
  DeliveryOrderRejectedError,
  type DeliveryPlatformOrderItem,
  type DeliveryPlatformOrderOption,
} from './delivery-platform-order.js';

// 同步到平台的菜單用這些代碼，訂單回來時才對得回本店的品項與選項
export const addOnCode = (menuItemId: string) => `addOn:${menuItemId}`;
export const comboCode = (comboGroupId: string, menuItemId: string) =>
  `combo:${comboGroupId}:${menuItemId}`;
export const modifierCode = (modifierId: string) => `modifier:${modifierId}`;
export const sweetnessCode = (level: SweetnessLevel) => `sweetness:${level}`;
// 同一個溫度底下能選的客製選項依品項而不同，所以代碼要帶品項
export const temperatureCode = (
  level: ServingTemperatureLevel,
  menuItemId: string,
) => `temperature:${level}:${menuItemId}`;

type Selections = Pick<
  CreateOrderItemDto,
  'addOns' | 'modifiers' | 'servingTemperatureLevel' | 'sweetnessLevel'
>;

const unknownCode = (code: string) =>
  new DeliveryOrderRejectedError('invalidOrder', `不認得的選項代碼：${code}`);

const oneOf = <T extends string>(
  values: readonly T[],
  value: string,
  code: string,
): T => {
  const found = values.find((candidate) => candidate === value);
  if (!found) throw unknownCode(code);
  return found;
};

export const modifierIdsOf = (
  options: DeliveryPlatformOrderOption[],
): string[] =>
  options.flatMap(({ code, options: nested }) => [
    ...(code.startsWith('modifier:') ? [code.slice('modifier:'.length)] : []),
    ...modifierIdsOf(nested),
  ]);

// 只有某個溫度才能選的選項在平台菜單上放在溫度底下，在店裡屬於品項本身
export const liftTemperatureOptions = <T extends DeliveryPlatformOrderOption>(
  parent: T,
): T => ({
  ...parent,
  options: parent.options
    .map(liftTemperatureOptions)
    .flatMap((option) =>
      option.code.startsWith('temperature:')
        ? [{ ...option, options: [] }, ...option.options]
        : [option],
    ),
});

const toSelections = (
  options: DeliveryPlatformOrderOption[],
  groupIdOf: ReadonlyMap<string, string>,
  isNested = false,
): Selections => {
  const selections: Selections = { addOns: [], modifiers: {} };

  for (const { code, options: nested, quantity } of options) {
    const [kind, first = '', second = ''] = code.split(':');
    switch (kind) {
      case 'addOn':
      case 'combo': {
        if (isNested || quantity !== 1) throw unknownCode(code);
        selections.addOns.push({
          ...toSelections(nested, groupIdOf, true),
          menuItemId: kind === 'combo' ? second : first,
          ...(kind === 'combo' && { comboGroupId: first }),
        });
        break;
      }
      case 'modifier': {
        const groupId = groupIdOf.get(first);
        if (!groupId || quantity !== 1) throw unknownCode(code);
        (selections.modifiers[groupId] ??= []).push(first);
        break;
      }
      case 'sweetness':
        selections.sweetnessLevel = oneOf(
          sweetnessLevelEnum.enumValues,
          first,
          code,
        );
        break;
      case 'temperature':
        selections.servingTemperatureLevel = oneOf(
          servingTemperatureLevelEnum.enumValues,
          first,
          code,
        );
        break;
      default:
        throw unknownCode(code);
    }
  }

  return selections;
};

export const toOrderItemInput = (
  { code, options, quantity }: DeliveryPlatformOrderItem,
  groupIdOf: ReadonlyMap<string, string>,
): CreateOrderItemDto => ({
  ...toSelections(options, groupIdOf),
  menuItemId: code,
  quantity,
});
