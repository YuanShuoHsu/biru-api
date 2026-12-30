import type {
  OrderItem,
  OrderItemAddOnSnapshot,
  OrderMode,
} from '../db/schema/orders.js';
import type { Refund } from '../db/schema/refunds.js';

export const LABEL_ORDER_MODES = [
  'counter',
  'driveThru',
  'pickup',
] as const satisfies readonly OrderMode[];

export type LabelKey = { orderItemId: string; part: number; unit: number };

export type OrderLabel = LabelKey & {
  addOns: OrderItemAddOnSnapshot[];
  count: number;
  index: number;
  participantNickname: string | null;
  product: Pick<
    OrderItem | OrderItemAddOnSnapshot,
    | 'cupSeal'
    | 'menuItemName'
    | 'modifiers'
    | 'servingTemperatureLevel'
    | 'sweetnessLevel'
  >;
};

export const labelKeyOf = ({ orderItemId, part, unit }: LabelKey) =>
  `${orderItemId}:${part}:${unit}`;

// 有供應溫度的就是飲品，自己一杯
const isDrink = ({
  cupSeal,
  servingTemperatureLevel,
}: OrderItemAddOnSnapshot) => !!cupSeal || !!servingTemperatureLevel;

/** 訂單的每一杯、每一份各一張；退掉的份數（含結果不明的退款）不列 */
export const orderLabelsOf = (
  items: OrderItem[],
  refunds: Pick<Refund, 'items' | 'scope'>[],
): OrderLabel[] => {
  if (refunds.some(({ scope }) => scope === 'full')) return [];

  const refundedQuantityOf = (orderItemId: string) =>
    refunds
      .flatMap((refund) => refund.items ?? [])
      .filter((item) => item.orderItemId === orderItemId)
      .reduce((sum, { quantity }) => sum + quantity, 0);

  const labels = items
    .toSorted(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    )
    .flatMap((item) => {
      const addOns = (item.addOns ?? []).map((addOn, index) => ({
        addOn,
        part: index + 1,
      }));
      const drinks = addOns.filter(({ addOn }) => isDrink(addOn));
      const others = addOns.filter(({ addOn }) => !isDrink(addOn));
      // 選項全是飲品的套餐，本身沒有東西可以貼
      const isDrinkSet =
        !others.length && drinks.some(({ addOn }) => addOn.comboGroupId);

      const parts = [
        ...(isDrinkSet
          ? []
          : [
              {
                addOns: others.map(({ addOn }) => addOn),
                part: 0,
                product: item,
              },
            ]),
        ...drinks.map(({ addOn, part }) => ({
          addOns: [],
          part,
          product: addOn,
        })),
      ];

      return Array.from(
        {
          length: Math.max(0, item.orderQuantity - refundedQuantityOf(item.id)),
        },
        (_, index) =>
          parts.map((part) => ({
            ...part,
            orderItemId: item.id,
            participantNickname: item.participantNickname,
            unit: index + 1,
          })),
      ).flat();
    });

  return labels.map((label, index) => ({
    ...label,
    count: labels.length,
    index: index + 1,
  }));
};
