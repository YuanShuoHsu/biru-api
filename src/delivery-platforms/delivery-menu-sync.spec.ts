import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AxiosError } from 'axios';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { of, throwError } from 'rxjs';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import { PublicMenusService } from '../menus/menus-public.service.js';
import { MenuItemSalesService } from '../orders/menu-item-sales.service.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';

import { DeliveryMenuSyncService } from './delivery-menu-sync.service.js';
import {
  liftTemperatureOptions,
  toOrderItemInput,
} from './delivery-platform-codes.js';
import type { DeliveryPlatformOrderOption } from './delivery-platform-order.js';
import { DeliveryPlatformStoresService } from './delivery-platform-stores.service.js';
import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import type { toFoodpandaCatalog } from './foodpanda-catalog.js';
import { FoodpandaService } from './foodpanda.service.js';
import type { toUberMenu } from './uber-eats-menu.js';
import { UberEatsService } from './uber-eats.service.js';

const ORG = 'org';
const ENV: Record<string, string> = {
  FOODPANDA_API_URL: 'https://panda.test',
  FOODPANDA_CHAIN_CODE: 'biru',
  FOODPANDA_PASSWORD: 'password',
  FOODPANDA_USERNAME: 'username',
  FOODPANDA_WEBHOOK_SECRET: 'panda-secret',
  UBER_EATS_CLIENT_ID: 'client',
  UBER_EATS_CLIENT_SECRET: 'uber-secret',
  UBER_EATS_OPERATION_MODE: 'Test',
};
const UBER = 'https://test-api.uber.com';
const PANDA = 'https://panda.test/v2/chains/biru';

type UberMenu = ReturnType<typeof toUberMenu>;
type Catalog = ReturnType<typeof toFoodpandaCatalog>;

const name = (text: string) => `'{"zh-TW":"${text}"}'`;

describe('外送平台菜單同步', () => {
  let client: PGlite;
  let db: DrizzleDB;
  const post = vi.fn();
  const put = vi.fn();

  const build = (env = ENV) => {
    const config = { get: (key: string) => env[key] } as ConfigService;
    const http = { post, put } as never;
    const uberEats = new UberEatsService(config, http);
    const foodpanda = new FoodpandaService(config, http);
    const platforms = new DeliveryPlatformsService(
      db,
      {} as never,
      foodpanda,
      uberEats,
    );
    const sync = new DeliveryMenuSyncService(
      db,
      platforms,
      foodpanda,
      new PublicMenusService(
        db,
        new MenuItemSalesService(db),
        new MenuStockService(db, new EventEmitter2()),
      ),
      uberEats,
    );

    return {
      stores: new DeliveryPlatformStoresService(db, sync, platforms),
      sync,
    };
  };

  const only = (platform: 'Foodpanda' | 'UberEats') =>
    client.exec(
      `update delivery_platform_store set is_enabled = platform = '${platform}'`,
    );
  const calls = () =>
    [...post.mock.calls, ...put.mock.calls]
      .map(([url, body]) => ({ body, url: String(url) }))
      .filter(({ url }) => !/token|login/.test(url));
  const clearCalls = () => {
    post.mockClear();
    put.mockClear();
  };
  const lastBody = <T>(mock: typeof post) => mock.mock.lastCall?.[1] as T;
  const uploadedUberMenu = () => lastBody<UberMenu>(put);
  const uploadedCatalog = () =>
    lastBody<{ catalog: Catalog }>(put).catalog.items;
  const uberItem = (code: string) => {
    const found = uploadedUberMenu().items.find(({ id }) => id === code);
    if (!found) throw new Error(`沒有 ${code}`);
    return found;
  };
  const uberGroup = (id: string) =>
    uploadedUberMenu().modifier_groups.find((group) => group.id === id);
  const optionIds = (id: string) =>
    uberGroup(id)?.modifier_options.map((option) => option.id);
  const storeRow = async (platform: string) =>
    (
      await client.query<Record<string, unknown>>(
        `select * from delivery_platform_store where platform = '${platform}'`,
      )
    ).rows[0];

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
  }, 60_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    post.mockReset().mockImplementation((url: string) =>
      of({
        data: /token|login/.test(url)
          ? { access_token: 'token', expires_in: 7200 }
          : {},
      }),
    );
    put.mockReset().mockReturnValue(of({ data: {} }));
    await client.exec(
      `truncate menu, catalog_item, catalog_section, catalog_modifier_group, organization cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('${ORG}', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-18:00');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', ${name('菜單')});
       insert into catalog_section (id, name, sort_order) values ('drinks', ${name('飲品')}, 1), ('food', ${name('餐點')}, 2);
       insert into catalog_item (id, catalog_section_id, name, serving_temperatures, sweetness) values
         ('latte', 'drinks', ${name('拿鐵')}, '{Iced,Hot}', 'Adjustable'),
         ('cookie', 'food', ${name('餅乾')}, '{}', 'NotApplicable'),
         ('set', 'food', ${name('套餐')}, '{}', 'NotApplicable'),
         ('toast', 'food', ${name('吐司')}, '{}', 'NotApplicable');
       insert into menu_item (id, menu_id, catalog_item_id, available_modes) values
         ('latte', 'menu', 'latte', '{dineIn,pickup}'), ('cookie', 'menu', 'cookie', '{pickup}'),
         ('set', 'menu', 'set', '{pickup}'), ('toast', 'menu', 'toast', '{dineIn}');
       insert into offer (id, menu_item_id, price, created_at) values
         ('latte-offer', 'latte', 100, now()), ('cookie-offer', 'cookie', 50, now()),
         ('set-offer', 'set', 200, now()), ('toast-offer', 'toast', 150, now());
       insert into catalog_item_add_on (id, catalog_item_id, add_on_catalog_item_id, price) values
         ('latte-cookie', 'latte', 'cookie', 40), ('set-cookie', 'set', 'cookie', null);
       insert into catalog_item_combo_group (id, catalog_item_id, display_name, included_price) values
         ('drink', 'set', ${name('飲料')}, 90);
       insert into catalog_item_combo_choice (id, catalog_item_combo_group_id, choice_catalog_section_id) values
         ('any-drink', 'drink', 'drinks');
       insert into catalog_modifier_group (id, display_name, min_selection_count, max_selection_count, sort_order) values
         ('size', ${name('杯型')}, 0, 1, 1), ('milk', ${name('奶類')}, 1, 1, 2), ('extra', ${name('加料')}, 0, null, 3);
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment, serving_temperatures, customer_provided_cup, sort_order) values
         ('large', 'size', ${name('大杯')}, 20, '{Iced}', false, 1),
         ('own-cup', 'size', ${name('自備杯')}, null, null, true, 2),
         ('dairy', 'milk', ${name('鮮乳')}, null, null, false, 1),
         ('oat', 'milk', ${name('燕麥奶')}, 10, null, false, 2),
         ('foam', 'extra', ${name('奶蓋')}, 30, null, false, 1),
         ('shot', 'extra', ${name('濃縮')}, 20, null, false, 2),
         ('syrup', 'extra', ${name('糖漿')}, 10, null, false, 3);
       insert into catalog_modifier_rule (id, catalog_modifier_id, other_catalog_modifier_id, kind) values
         ('no-both', 'shot', 'foam', 'excludes'), ('needs', 'syrup', 'shot', 'requires');
       insert into catalog_item_modifier_group (id, catalog_item_id, catalog_modifier_group_id, sort_order) values
         ('latte-size', 'latte', 'size', 1), ('latte-milk', 'latte', 'milk', 2), ('latte-extra', 'latte', 'extra', 3);
       insert into delivery_platform_store (organization_id, platform, external_store_id, is_enabled) values
         ('${ORG}', 'UberEats', 'uber-store', true), ('${ORG}', 'Foodpanda', 'panda-store', true);`,
    );
  });

  it('沒設定平台金鑰或門市沒啟用時，什麼都不送', async () => {
    await build({}).sync.syncAll();
    await build({}).sync.onMenuUpdated({ organizationId: ORG });
    await client.exec('update delivery_platform_store set is_enabled = false');
    await build().sync.syncAll();
    await build().sync.onMenuUpdated({ organizationId: ORG });

    expect(post).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  describe('Uber Eats', () => {
    beforeEach(() => only('UberEats'));

    it('送出整份菜單與特殊營業日，沒有變動就不再送', async () => {
      const { sync } = build();

      await sync.sync(ORG);
      expect(calls().map(({ url }) => url)).toEqual([
        `${UBER}/v1/eats/stores/uber-store/holiday-hours`,
        `${UBER}/v2/eats/stores/uber-store/menus`,
      ]);
      const [menu] = uploadedUberMenu().menus;
      expect(menu.category_ids).toEqual(['drinks', 'food']);
      expect(menu.service_availability).toHaveLength(7);
      expect(menu.service_availability[0]).toEqual({
        day_of_week: 'monday',
        time_periods: [{ end_time: '18:00', start_time: '09:00' }],
      });
      expect(await storeRow('UberEats')).toMatchObject({
        menu_hash: expect.any(String),
        menu_sync_error: null,
        menu_synced_at: expect.any(Date),
        sold_out_codes: [],
      });

      clearCalls();
      await sync.syncAll();
      expect(calls()).toEqual([]);
    });

    it('只列可以外帶的品項，金額以元的百分之一表示', async () => {
      await build().sync.sync(ORG);

      expect(uploadedUberMenu().categories).toEqual([
        {
          entities: [{ id: 'latte', type: 'ITEM' }],
          id: 'drinks',
          title: { translations: { zh_tw: '飲品' } },
        },
        {
          entities: [
            { id: 'cookie', type: 'ITEM' },
            { id: 'set', type: 'ITEM' },
          ],
          id: 'food',
          title: { translations: { zh_tw: '餐點' } },
        },
      ]);
      expect(uberItem('latte')).toMatchObject({
        external_data: 'latte',
        price_info: { price: 10_000 },
        suspension_info: { suspension: { suspend_until: 0 } },
        title: { translations: { zh_tw: '拿鐵' } },
      });
    });

    it('只有冰的才能選的選項放在冰的溫度底下，自備杯不列', async () => {
      await build().sync.sync(ORG);

      expect(uberItem('latte').modifier_group_ids).toEqual({
        ids: [
          'latte.temperature',
          'latte.sweetness',
          'latte.milk',
          'latte.extra',
          'latte.addOns',
        ],
      });
      expect(optionIds('latte.temperature')).toEqual([
        'temperature:RegularIce:latte',
        'temperature:LessIce:latte',
        'temperature:LightIce:latte',
        'temperature:NoIce:latte',
        'temperature:Warm:latte',
        'temperature:Hot:latte',
      ]);
      expect(uberItem('temperature:NoIce:latte').modifier_group_ids).toEqual({
        ids: ['latte.size.Iced'],
      });
      expect(uberItem('temperature:Hot:latte')).not.toHaveProperty(
        'modifier_group_ids',
      );
      expect(optionIds('latte.size.Iced')).toEqual(['modifier:large']);
      expect(uberGroup('latte.milk')?.quantity_info).toEqual({
        quantity: { max_permitted: 1, min_permitted: 1 },
      });
    });

    it('平台表達不了的互斥與先選條件，不列會選錯的選項', async () => {
      await build().sync.sync(ORG);

      expect(optionIds('latte.extra')).toEqual(['modifier:foam']);
    });

    it('同一個加購依所在的品項用不同的價格，套餐選項用補差額', async () => {
      await build().sync.sync(ORG);

      expect(uberItem('addOn:cookie').price_info).toEqual({
        overrides: [
          {
            context_type: 'MODIFIER_GROUP',
            context_value: 'set.addOns',
            price: 5000,
          },
        ],
        price: 4000,
      });
      expect(uberItem('combo:drink:latte').price_info).toEqual({
        price: 1000,
      });
      expect(optionIds('set.drink')).toEqual(['combo:drink:latte']);
    });

    it('必選的選項都選不了的品項不列入', async () => {
      await client.exec(
        `update catalog_modifier set customer_provided_cup = true where catalog_modifier_group_id = 'milk'`,
      );

      await build().sync.sync(ORG);

      // 套餐只能配拿鐵，也一起不列
      expect(
        uploadedUberMenu().categories.flatMap(({ entities }) => entities),
      ).toEqual([{ id: 'cookie', type: 'ITEM' }]);
    });

    it('售完與恢復供應只更新受影響的品項，不重送菜單', async () => {
      const { sync } = build();
      await sync.sync(ORG);
      clearCalls();

      await client.exec(
        `update offer set availability = 'SoldOut' where id = 'latte-offer'`,
      );
      await sync.onMenuUpdated({ organizationId: ORG });

      // 只能配拿鐵的套餐也跟著售完
      const items = `${UBER}/v2/eats/stores/uber-store/menus/items`;
      expect(calls()).toEqual(
        ['combo%3Adrink%3Alatte', 'latte', 'set'].map((id) => ({
          body: {
            suspension_info: {
              suspension: {
                reason: 'Sold out',
                suspend_until: 8_640_000_000,
              },
            },
          },
          url: `${items}/${id}`,
        })),
      );

      clearCalls();
      await client.exec(
        `update offer set availability = 'InStock' where id = 'latte-offer'`,
      );
      await sync.sync(ORG);
      expect(calls().map(({ url }) => url)).toEqual(
        ['combo%3Adrink%3Alatte', 'latte', 'set'].map((id) => `${items}/${id}`),
      );
      expect(calls()[0].body).toEqual({
        suspension_info: { suspension: { suspend_until: 0 } },
      });
      expect(await storeRow('UberEats')).toMatchObject({ sold_out_codes: [] });
    });

    it('不在供應時段的品項當作售完', async () => {
      const today = new Intl.DateTimeFormat('en', {
        timeZone: 'Asia/Taipei',
        weekday: 'short',
      })
        .format(new Date())
        .slice(0, 2);
      const others = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].filter(
        (day) => day !== today,
      );
      await client.exec(
        `update offer set available_hours = '${others.join(',')} 09:00-10:00' where id = 'cookie-offer'`,
      );

      await build().sync.sync(ORG);

      expect(await storeRow('UberEats')).toMatchObject({
        sold_out_codes: ['addOn:cookie', 'cookie'],
      });
    });

    it('改價或改營業時間就重送整份菜單', async () => {
      const { sync } = build();
      await sync.sync(ORG);

      for (const change of [
        `update offer set price = 110 where id = 'latte-offer'`,
        `update organization set opening_hours = 'Mo-Fr 10:00-17:00'`,
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through) values ('off', '${ORG}', (now() + interval '3 days')::date, (now() + interval '9 days')::date)`,
      ]) {
        clearCalls();
        await client.exec(change);
        await sync.syncAll();
        expect(put).toHaveBeenCalledTimes(1);
      }
      expect(uberItem('latte').price_info).toEqual({ price: 11_000 });
      expect(
        Object.values(lastBody<{ holiday_hours: object }>(post).holiday_hours),
      ).toContainEqual({
        open_time_periods: [{ end_time: '00:00', start_time: '00:00' }],
      });
    });

    it('沒送成功時記下原因，下次再送成功就清掉', async () => {
      const { stores, sync } = build();
      put.mockReturnValueOnce(
        throwError(() => new AxiosError('timeout', 'ECONNABORTED')),
      );

      await sync.sync(ORG);
      expect(await stores.list(ORG)).toContainEqual({
        commissionRate: null,
        externalStoreId: 'uber-store',
        isEnabled: true,
        menuSyncError: 'Uber Eats ECONNABORTED',
        menuSyncedAt: null,
        platform: 'UberEats',
      });

      await sync.syncAll();
      expect(await stores.list(ORG)).toContainEqual({
        commissionRate: null,
        externalStoreId: 'uber-store',
        isEnabled: true,
        menuSyncError: null,
        menuSyncedAt: expect.any(Date),
        platform: 'UberEats',
      });
    });

    it('重新儲存門市設定會重送菜單', async () => {
      const { stores, sync } = build();
      await sync.sync(ORG);
      clearCalls();

      await stores.update(ORG, 'UberEats', {
        externalStoreId: 'uber-store',
        isEnabled: true,
      });
      await sync.sync(ORG);

      expect(put).toHaveBeenCalled();
    });

    it('照菜單上的代碼送回來的訂單，店裡認得', async () => {
      await build().sync.sync(ORG);
      const pick = (
        code: string,
        options: string[] = [],
      ): DeliveryPlatformOrderOption => {
        expect(uberItem(code)).toBeDefined();
        return {
          code,
          options: options.map((id) => pickOption(id)),
          quantity: 1,
          unitPrice: 0,
        };
      };
      const pickOption = (id: string) =>
        pick(
          id,
          id === 'combo:drink:latte'
            ? ['temperature:NoIce:latte', 'sweetness:HalfSugar', 'modifier:oat']
            : id === 'temperature:NoIce:latte'
              ? ['modifier:large']
              : [],
        );
      const groupIdOf = new Map([
        ['foam', 'extra'],
        ['large', 'size'],
        ['oat', 'milk'],
      ]);
      const inputs = [
        pick('latte', [
          'temperature:NoIce:latte',
          'sweetness:NoSugar',
          'modifier:oat',
          'modifier:foam',
          'addOn:cookie',
        ]),
        pick('set', ['combo:drink:latte']),
      ].map((item) =>
        toOrderItemInput(
          liftTemperatureOptions({ ...item, name: '', note: null }),
          groupIdOf,
        ),
      );

      const resolved = await new OrderPricingService(db).resolveOrderItems(
        ORG,
        inputs,
        'pickup',
        null,
        null,
      );

      expect(resolved).toMatchObject([
        {
          addOns: [{ menuItemId: 'cookie' }],
          modifiers: expect.arrayContaining(
            ['foam', 'large', 'oat'].map((modifierId) =>
              expect.objectContaining({ modifierId }),
            ),
          ),
          servingTemperatureLevel: 'NoIce',
          sweetnessLevel: 'NoSugar',
          // 100 + 大杯 20 + 燕麥奶 10 + 奶蓋 30 + 加購 40
          unitPrice: '200.00',
        },
        {
          addOns: [
            {
              menuItemId: 'latte',
              servingTemperatureLevel: 'NoIce',
              sweetnessLevel: 'HalfSugar',
            },
          ],
          // 200 + 補差額 10 + 大杯 20 + 燕麥奶 10
          unitPrice: '240.00',
        },
      ]);
    });
  });

  describe('foodpanda', () => {
    beforeEach(() => only('Foodpanda'));

    it('送出目錄：每個商品都有分類，選項的價格寫在群組上', async () => {
      await build().sync.sync(ORG);

      expect(calls().map(({ url }) => url)).toEqual([`${PANDA}/catalog`]);
      expect(put.mock.lastCall?.[1]).toMatchObject({
        vendors: ['panda-store'],
      });
      const items = uploadedCatalog();
      expect(items['menu']).toMatchObject({
        menuType: 'DELIVERY',
        products: {
          cookie: { type: 'Product' },
          latte: { type: 'Product' },
          set: { type: 'Product' },
        },
      });
      expect(items['latte']).toMatchObject({
        price: '100.00',
        title: { default: '拿鐵' },
        toppings: { 'latte.milk': { type: 'Topping' } },
      });
      expect(items['latte.milk']).toMatchObject({
        products: {
          'modifier:dairy': { price: '0.00' },
          'modifier:oat': { price: '10.00' },
        },
        quantity: { maximum: 1, minimum: 1 },
      });
      expect(items['set.addOns']).toMatchObject({
        products: { 'addOn:cookie': { price: '50.00' } },
      });
      expect(items['latte.addOns']).toMatchObject({
        products: { 'addOn:cookie': { price: '40.00' } },
      });

      const values = Object.values(items);
      const categorized = values
        .filter(({ type }) => type === 'Category')
        .flatMap(({ products }) => Object.keys(products as object));
      expect(categorized.sort()).toEqual(
        values
          .filter(({ type }) => type === 'Product')
          .map(({ id }) => id)
          .sort(),
      );
      for (const { products, schedule, toppings } of values)
        for (const references of [products, schedule, toppings])
          for (const [id, { type }] of Object.entries(
            (references ?? {}) as Record<string, { type: string }>,
          ))
            expect(items[id]?.type).toBe(type);
    });

    it('公休日從每週時段空出來，特殊時段只列當天', async () => {
      vi.useFakeTimers({
        now: new Date('2027-01-04T10:00:00+08:00'),
        toFake: ['Date'],
      });
      await client.exec(
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours) values
           ('off', '${ORG}', '2027-01-06', '2027-01-07', null),
           ('short', '${ORG}', '2027-01-08', '2027-01-08', 'Mo-Su 10:00-12:00')`,
      );

      await build().sync.sync(ORG);
      vi.useRealTimers();

      const entries = Object.values(uploadedCatalog()).filter(
        ({ type }) => type === 'ScheduleEntry',
      );
      expect(entries).toHaveLength(3);
      expect(entries).toMatchObject([
        {
          endDate: '2027-01-05',
          endTime: '18:00:00',
          startTime: '09:00:00',
        },
        { startDate: '2027-01-09', startTime: '09:00:00' },
        {
          endDate: '2027-01-08',
          endTime: '12:00:00',
          startDate: '2027-01-08',
          startTime: '10:00:00',
        },
      ]);
    });

    it('目錄匯入後的下一輪再送售完，並分開品項與選項', async () => {
      const { sync } = build();
      await client.exec(
        `update offer set availability = 'SoldOut' where id = 'cookie-offer'`,
      );
      await sync.sync(ORG);
      clearCalls();

      await sync.syncAll();

      const url = `${PANDA}/vendors/panda-store/catalog/items/availability`;
      expect(calls()).toEqual([
        { body: { isAvailable: false, items: ['cookie'], type: 'ITEM' }, url },
        {
          body: {
            isAvailable: false,
            items: ['addOn:cookie'],
            type: 'TOPPING',
          },
          url,
        },
      ]);
    });
  });
});
