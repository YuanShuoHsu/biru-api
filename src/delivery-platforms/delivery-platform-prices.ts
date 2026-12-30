import type { OrderItemModifierSnapshot } from '../db/schema/orders.js';
import type { ResolvedOrderItem } from '../orders/order-pricing.service.js';

import { modifierCode } from './delivery-platform-codes.js';
import type {
  DeliveryPlatformOrderItem,
  DeliveryPlatformOrderOption,
} from './delivery-platform-order.js';

const totalOf = ({
  options,
  unitPrice,
}: Pick<DeliveryPlatformOrderOption, 'options' | 'unitPrice'>): number =>
  options.reduce((sum, option) => sum + totalOf(option), unitPrice);

const priceModifiers = (
  modifiers: OrderItemModifierSnapshot[],
  options: DeliveryPlatformOrderOption[],
): OrderItemModifierSnapshot[] =>
  modifiers.map((modifier) => ({
    ...modifier,
    priceAdjustment: (
      options.find(({ code }) => code === modifierCode(modifier.modifierId))
        ?.unitPrice ?? 0
    ).toFixed(2),
  }));

// 平台售價可以和店內不同，金額一律以客人在平台上付的為準
export const applyPlatformPrices = (
  resolved: ResolvedOrderItem,
  item: DeliveryPlatformOrderItem,
): ResolvedOrderItem => {
  const addOnOptions = item.options.filter(({ code }) =>
    /^(addOn|combo):/.test(code),
  );

  return {
    ...resolved,
    addOns: resolved.addOns.map((addOn, index) => {
      const option = addOnOptions[index];

      return {
        ...addOn,
        modifiers: priceModifiers(addOn.modifiers, option.options),
        unitPrice: (addOn.comboGroupId
          ? totalOf(option)
          : option.unitPrice
        ).toFixed(2),
      };
    }),
    basePrice: item.unitPrice.toFixed(2),
    modifiers: priceModifiers(resolved.modifiers, item.options),
    promotions: [],
    unitPrice: totalOf(item).toFixed(2),
  };
};
