import type { OrderItem } from '../db/schema/orders.js';

export type PreparedItems = Record<string, string[]>;

type PreparableItem = Pick<OrderItem, 'addOns' | 'id' | 'menuItemId'>;

// 套餐本身沒設工作站時只做選到的品項；要和 OrdersService 篩選工作站品項的 SQL 一致
const partsOf = (
  { addOns, menuItemId }: PreparableItem,
  stationIdOf: ReadonlyMap<string, string>,
): string[] => {
  const options = (addOns ?? []).flatMap(({ comboGroupId, menuItemId }) =>
    comboGroupId ? menuItemId : [],
  );

  return options.length && !stationIdOf.has(menuItemId)
    ? options
    : [menuItemId, ...options];
};

const stationPartsOf = (
  item: PreparableItem,
  stationIdOf: ReadonlyMap<string, string>,
  stationId: string | undefined,
): string[] =>
  partsOf(item, stationIdOf).filter(
    (part) => !stationId || (stationIdOf.get(part) ?? stationId) === stationId,
  );

export const isItemPrepared = (
  item: PreparableItem,
  preparedItems: PreparedItems | null,
  stationIdOf: ReadonlyMap<string, string>,
  stationId?: string,
): boolean =>
  stationPartsOf(item, stationIdOf, stationId).every((part) =>
    preparedItems?.[item.id]?.includes(part),
  );

export const markPrepared = (
  items: PreparableItem[],
  preparedItems: PreparedItems | null,
  stationIdOf: ReadonlyMap<string, string>,
  stationId?: string,
): PreparedItems =>
  Object.fromEntries(
    items.map((item) => [
      item.id,
      [
        ...new Set([
          ...(preparedItems?.[item.id] ?? []),
          ...stationPartsOf(item, stationIdOf, stationId),
        ]),
      ],
    ]),
  );

export const unmarkPrepared = (
  items: PreparableItem[],
  preparedItems: PreparedItems | null,
  stationIdOf: ReadonlyMap<string, string>,
  stationId?: string,
): PreparedItems =>
  Object.fromEntries(
    items.map((item) => {
      const parts = stationPartsOf(item, stationIdOf, stationId);

      return [
        item.id,
        (preparedItems?.[item.id] ?? []).filter(
          (part) => !parts.includes(part),
        ),
      ];
    }),
  );
