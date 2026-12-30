// https://integration-middleware.stg.restaurant-partners.com/apidocs/pos-middleware-api#tag/Catalog-Import
import { DAY_MS } from '../common/constants/timezone.js';
import type { Day } from '../common/utils/opening-hours.js';
import { imageVersion } from '../images/image-url.js';

import type { DeliveryHours, DeliveryPeriod } from './delivery-hours.js';
import {
  type DeliveryMenu,
  type DeliveryMenuEntry,
  flattenDeliveryMenu,
} from './delivery-menu.js';

const WEEK_DAYS: Record<Day, string> = {
  Mo: 'MONDAY',
  Tu: 'TUESDAY',
  We: 'WEDNESDAY',
  Th: 'THURSDAY',
  Fr: 'FRIDAY',
  Sa: 'SATURDAY',
  Su: 'SUNDAY',
};

const MENU_ID = 'menu';
const OPTIONS_CATEGORY_ID = 'options';

type CatalogItem = { id: string; type: string } & Record<string, unknown>;

const text = (value: string) => ({ default: value });

const byId = <T extends { id: string }>(items: T[]): Record<string, T> =>
  Object.fromEntries(items.map((item) => [item.id, item]));

const references = (type: string, ids: string[]) =>
  byId(ids.map((id, index) => ({ id, order: index + 1, type })));

const nextDate = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

const scheduleEntry = (
  { end, start }: DeliveryPeriod,
  dates: { endDate?: string; startDate?: string; weekDays?: string[] },
): CatalogItem => ({
  id: [
    'schedule',
    dates.startDate,
    dates.endDate,
    dates.weekDays?.map((day) => day.slice(0, 2)).join(''),
    start,
    end,
  ]
    .filter(Boolean)
    .join('.'),
  type: 'ScheduleEntry',
  startTime: `${start}:00`,
  endTime: `${end}:00`,
  ...dates,
});

// 沒有「某天公休」的寫法：每週時段避開特殊日期，特殊日期另外列當天的時段
const toSchedule = ({ exceptions, weekly }: DeliveryHours): CatalogItem[] => {
  const daysOf = new Map<
    string,
    { period: DeliveryPeriod; weekDays: string[] }
  >();
  for (const { day, periods } of weekly)
    for (const period of periods) {
      const key = `${period.start}-${period.end}`;
      const found = daysOf.get(key) ?? { period, weekDays: [] };
      found.weekDays.push(WEEK_DAYS[day]);
      daysOf.set(key, found);
    }

  const dates = exceptions.map(({ date }) => date);
  const ranges = [undefined, ...dates]
    .map((previous, index) => ({
      endDate: dates[index] && nextDate(dates[index], -1),
      startDate: previous && nextDate(previous, 1),
    }))
    .filter(
      ({ endDate, startDate }) =>
        !startDate || !endDate || startDate <= endDate,
    );

  return [
    ...ranges.flatMap(({ endDate, startDate }) =>
      [...daysOf.values()].map(({ period, weekDays }) =>
        scheduleEntry(period, {
          ...(startDate && { startDate }),
          ...(endDate && { endDate }),
          weekDays,
        }),
      ),
    ),
    ...exceptions.flatMap(({ date, periods }) =>
      periods.map((period) =>
        scheduleEntry(period, { endDate: date, startDate: date }),
      ),
    ),
  ];
};

export const toFoodpandaCatalog = (
  menu: DeliveryMenu,
  hours: DeliveryHours,
) => {
  const { groups, items, options } = flattenDeliveryMenu(menu);
  const schedule = toSchedule(hours);
  const imageUrls = new Set<string>();

  const toProduct = (entry: DeliveryMenuEntry, price?: string): CatalogItem => {
    if (entry.imageUrl) imageUrls.add(entry.imageUrl);

    return {
      id: entry.code,
      type: 'Product',
      title: text(entry.title),
      ...(entry.description && { description: text(entry.description) }),
      ...(price && { price }),
      ...(entry.imageUrl && {
        images: references('Image', [imageVersion(entry.imageUrl)]),
      }),
      ...(entry.groups.length && {
        toppings: references(
          'Topping',
          entry.groups.map(({ id }) => id),
        ),
      }),
    };
  };

  const itemProducts = [...items.values()].map((entry) =>
    toProduct(entry, entry.price.toFixed(2)),
  );
  // 選項的價格一律寫在引用它的群組上
  const optionProducts = [...options.values()].map((entry) => toProduct(entry));

  const catalogItems: CatalogItem[] = [
    {
      id: MENU_ID,
      type: 'Menu',
      title: text('菜單'),
      menuType: 'DELIVERY',
      products: references('Product', [...items.keys()]),
      schedule: references(
        'ScheduleEntry',
        schedule.map(({ id }) => id),
      ),
    },
    ...schedule,
    ...menu.categories.map((category, index) => ({
      id: category.id,
      type: 'Category',
      title: text(category.title),
      order: index + 1,
      products: references(
        'Product',
        category.items.map(({ code }) => code),
      ),
    })),
    // 每個商品都要屬於一個分類；這個分類不在菜單裡，客人看不到
    ...(options.size
      ? [
          {
            id: OPTIONS_CATEGORY_ID,
            type: 'Category',
            title: text('選項'),
            order: menu.categories.length + 1,
            products: references('Product', [...options.keys()]),
          },
        ]
      : []),
    ...itemProducts,
    ...optionProducts,
    ...[...groups.values()].map((group) => ({
      id: group.id,
      type: 'Topping',
      title: text(group.title),
      quantity: { maximum: group.max, minimum: group.min },
      products: byId(
        group.options.map(({ code, price }, index) => ({
          id: code,
          order: index + 1,
          price: price.toFixed(2),
          type: 'Product',
        })),
      ),
    })),
    ...[...imageUrls].map((url) => ({
      id: imageVersion(url),
      type: 'Image',
      url,
    })),
  ];

  return { items: byId(catalogItems) };
};
