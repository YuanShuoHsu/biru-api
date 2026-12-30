// https://developer.uber.com/docs/eats/references/api/v2/put-eats-stores-storeid-menu
import type { Day } from '../common/utils/opening-hours.js';

import type { DeliveryHours, DeliveryPeriod } from './delivery-hours.js';
import {
  type DeliveryMenu,
  type DeliveryMenuEntry,
  flattenDeliveryMenu,
} from './delivery-menu.js';

const LOCALE = 'zh_tw';
const VAT_RATE_PERCENTAGE = 5;
const CENTS = 100;
// 官方範例用來表示無限期停售的時間；過去的時間代表供應中
const SUSPENDED_INDEFINITELY = 8_640_000_000;

const DAY_NAMES: Record<Day, string> = {
  Mo: 'monday',
  Tu: 'tuesday',
  We: 'wednesday',
  Th: 'thursday',
  Fr: 'friday',
  Sa: 'saturday',
  Su: 'sunday',
};

const CLOSED: DeliveryPeriod[] = [{ end: '00:00', start: '00:00' }];

const text = (value: string) => ({ translations: { [LOCALE]: value } });

const toTimePeriods = (periods: DeliveryPeriod[]) =>
  periods.map(({ end, start }) => ({ end_time: end, start_time: start }));

const quantity = (min: number, max: number) => ({
  quantity: { max_permitted: max, min_permitted: min },
});

const toCents = (price: number) => Math.round(price * CENTS);

export const toUberSuspension = (isAvailable: boolean) => ({
  suspension: {
    suspend_until: isAvailable ? 0 : SUSPENDED_INDEFINITELY,
    ...(!isAvailable && { reason: 'Sold out' }),
  },
});

export const toUberMenu = (menu: DeliveryMenu, { weekly }: DeliveryHours) => {
  const { groups, items, options } = flattenDeliveryMenu(menu);
  const pricesOf = new Map<string, { groupId: string; price: number }[]>();
  for (const group of groups.values())
    for (const { code, price } of group.options)
      pricesOf.set(code, [
        ...(pricesOf.get(code) ?? []),
        { groupId: group.id, price },
      ]);

  const toItem = ({
    code,
    description,
    groups: itemGroups,
    imageUrl,
    isAvailable,
    price,
    title,
  }: DeliveryMenuEntry) => {
    const overrides = (pricesOf.get(code) ?? [])
      .filter((found) => found.price !== price)
      .map((found) => ({
        context_type: 'MODIFIER_GROUP',
        context_value: found.groupId,
        price: toCents(found.price),
      }));

    return {
      id: code,
      external_data: code,
      title: text(title),
      ...(description && { description: text(description) }),
      ...(imageUrl && { image_url: imageUrl }),
      price_info: {
        price: toCents(price),
        ...(overrides.length && { overrides }),
      },
      // 只影響它作為選項的時候：每個選項最多選一份
      quantity_info: quantity(0, 1),
      suspension_info: toUberSuspension(isAvailable),
      ...(itemGroups.length && {
        modifier_group_ids: { ids: itemGroups.map(({ id }) => id) },
      }),
      tax_info: { vat_rate_percentage: VAT_RATE_PERCENTAGE },
    };
  };

  return {
    menus: [
      {
        id: 'menu',
        title: text('菜單'),
        service_availability: weekly
          .filter(({ periods }) => periods.length)
          .map(({ day, periods }) => ({
            day_of_week: DAY_NAMES[day],
            time_periods: toTimePeriods(periods),
          })),
        category_ids: menu.categories.map(({ id }) => id),
      },
    ],
    categories: menu.categories.map((category) => ({
      id: category.id,
      title: text(category.title),
      entities: category.items.map(({ code }) => ({ id: code, type: 'ITEM' })),
    })),
    items: [...items.values(), ...options.values()].map(toItem),
    modifier_groups: [...groups.values()].map((group) => ({
      id: group.id,
      title: text(group.title),
      quantity_info: quantity(group.min, group.max),
      modifier_options: group.options.map(({ code }) => ({
        id: code,
        type: 'ITEM',
      })),
    })),
  };
};

// https://developer.uber.com/docs/eats/references/api/v1/post-eats-stores-storeid-holidayhours
export const toUberHolidayHours = ({ exceptions }: DeliveryHours) => ({
  holiday_hours: Object.fromEntries(
    exceptions.map(({ date, periods }) => [
      date,
      {
        open_time_periods: toTimePeriods(periods.length ? periods : CLOSED),
      },
    ]),
  ),
});
