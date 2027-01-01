import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AxiosError } from 'axios';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createHmac } from 'node:crypto';
import { of, throwError } from 'rxjs';

import { testInvoiceMerchants } from '../../test/ecpay-merchants.js';
import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import { IngredientPriceHistoryService } from '../inventory/ingredient-price-history.service.js';
import { InventoryTransactionsService } from '../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';
import { PrepEstimateService } from '../orders/prep-estimate.service.js';
import { PointsService } from '../points/points.service.js';

import { DeliveryOrdersService } from './delivery-orders.service.js';
import { DeliveryPlatformStoresService } from './delivery-platform-stores.service.js';
import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import { FoodpandaWebhooksController } from './foodpanda-webhooks.controller.js';
import { type FoodpandaOrder, FoodpandaService } from './foodpanda.service.js';
import { UberEatsWebhooksController } from './uber-eats-webhooks.controller.js';
import { type UberOrder, UberEatsService } from './uber-eats.service.js';

const ORG = 'org';
const UBER_STORE = 'uber-store';
const PANDA_STORE = 'panda-store';
const ENV: Record<string, string> = {
  FOODPANDA_API_URL: 'https://panda.test/',
  FOODPANDA_CHAIN_CODE: 'biru',
  FOODPANDA_PASSWORD: 'password',
  FOODPANDA_USERNAME: 'username',
  FOODPANDA_WEBHOOK_SECRET: 'panda-secret',
  UBER_EATS_CLIENT_ID: 'client',
  UBER_EATS_CLIENT_SECRET: 'uber-secret',
  UBER_EATS_OPERATION_MODE: 'Test',
};

const money = (amount: number) => ({ gross: { amount_e5: amount * 100_000 } });

const uberOrder = (overrides: Partial<UberOrder> = {}): UberOrder => ({
  carts: [
    {
      items: [
        {
          cart_item_id: 'line-latte',
          customer_request: { special_instructions: '去吸管' },
          external_data: 'latte',
          id: 'uber-latte',
          quantity: { amount: 2 },
          selected_modifier_groups: [
            {
              selected_items: [
                {
                  cart_item_id: 'line-oat',
                  external_data: 'modifier:oat',
                  id: 'uber-oat',
                  quantity: { amount: 1 },
                },
              ],
            },
          ],
          title: '拿鐵',
        },
      ],
    },
  ],
  customers: [
    {
      contact: { phone: { number: '+886 2 0000 0000' } },
      is_primary_customer: true,
      name: { display_name: '王 小' },
      tax_profiles: [{ tax_profile_metadata: { mobile_barcode: '/ABC1234' } }],
    },
  ],
  display_id: '2A003',
  id: 'uber-order',
  payment: {
    payment_detail: {
      item_charges: {
        price_breakdown: [
          { cart_item_id: 'line-latte', total: money(260) },
          { cart_item_id: 'line-oat', total: money(40) },
        ],
      },
      promotions: {
        details: [
          {
            promo_funding_splits: [
              { amount_paid: money(30), funding_source: 'MERCHANT' },
              { amount_paid: money(50), funding_source: 'UBER' },
            ],
          },
        ],
      },
    },
  },
  store: { id: UBER_STORE },
  ...overrides,
});

const pandaOrder = (
  overrides: Partial<FoodpandaOrder> = {},
): FoodpandaOrder => ({
  code: 'n0s1-w0k1',
  corporateTaxId: '04595257',
  customer: { firstName: '陳', mobilePhone: '+886900000000' },
  discounts: [
    {
      sponsorships: [
        { amount: '20', sponsor: 'VENDOR' },
        { amount: '15', sponsor: 'PLATFORM' },
      ],
    },
  ],
  products: [
    {
      name: '拿鐵',
      quantity: '1',
      remoteCode: 'latte',
      selectedToppings: [
        { price: '55', quantity: 1, remoteCode: 'addOn:cookie' },
      ],
      unitPrice: '130',
    },
  ],
  shortCode: '42',
  token: 'panda-token',
  ...overrides,
});

const jwt = (
  payload: object,
  { alg = 'HS512', secret = ENV.FOODPANDA_WEBHOOK_SECRET } = {},
) => {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg })}.${encode(payload)}`;

  return `Bearer ${body}.${createHmac('sha512', secret).update(body).digest('base64url')}`;
};

const response = () => {
  const res = { json: vi.fn(), status: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
};

describe('外送平台訂單', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let events: EventEmitter2;
  const get = vi.fn();
  const post = vi.fn();

  const build = (env: Record<string, string> = ENV) => {
    const config = { get: (name: string) => env[name] } as ConfigService;
    const http = { get, post } as never;
    const inventory = new InventoryTransactionsService(
      db,
      events,
      new IngredientPriceHistoryService(db),
    );
    const menuStock = new MenuStockService(db, events);
    const pricing = new OrderPricingService(db);
    const uberEats = new UberEatsService(config, http);
    const foodpanda = new FoodpandaService(config, http);
    const deliveryOrders = new DeliveryOrdersService(
      db,
      new EcpayOrderRefundService(
        db,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new CouponsService(db, pricing),
        inventory,
        new PointsService(db, {} as never, {} as never),
        events,
        { t: (key: string) => key } as never,
        menuStock,
        {} as never,
        testInvoiceMerchants,
        {} as never,
        {} as never,
      ),
      events,
      inventory,
      menuStock,
      pricing,
      new PrepEstimateService(db),
    );
    const platforms = new DeliveryPlatformsService(
      db,
      deliveryOrders,
      foodpanda,
      uberEats,
    );

    return {
      foodpanda: new FoodpandaWebhooksController(
        deliveryOrders,
        platforms,
        foodpanda,
      ),
      platforms,
      stores: new DeliveryPlatformStoresService(
        db,
        { sync: vi.fn() } as never,
        platforms,
      ),
      uberEats: new UberEatsWebhooksController(
        deliveryOrders,
        platforms,
        uberEats,
      ),
    };
  };

  const notifyUber = (
    controller: UberEatsWebhooksController,
    eventType = 'orders.notification',
    secret = ENV.UBER_EATS_CLIENT_SECRET,
  ) => {
    const body = {
      event_type: eventType,
      meta: { resource_id: 'uber-order', user_id: UBER_STORE },
    };
    const rawBody = Buffer.from(JSON.stringify(body));

    return controller.receive(
      { rawBody } as never,
      createHmac('sha256', secret).update(rawBody).digest('hex'),
      body,
    );
  };

  const sendPanda = async (
    controller: FoodpandaWebhooksController,
    body: unknown = pandaOrder(),
    remoteId = PANDA_STORE,
  ) => {
    const res = response();
    await controller.receive(
      jwt({ service: 'middleware' }),
      remoteId,
      body,
      res as never,
    );
    return res;
  };

  const rows = async (query: string) =>
    (await client.query<Record<string, unknown>>(query)).rows;
  const actionsSent = () =>
    post.mock.calls.map(([url]) => String(url).split('/').at(-1));

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
  }, 60_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    events = new EventEmitter2();
    get.mockReset().mockReturnValue(of({ data: { order: uberOrder() } }));
    post.mockReset().mockImplementation((url: string) =>
      of({
        data: /token|login/.test(url)
          ? { access_token: 'token', expires_in: 7200 }
          : {},
      }),
    );
    await client.exec(
      `truncate "order", menu, catalog_item, catalog_modifier_group, organization cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('${ORG}', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路二段', '24/7');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}'), ('cookie', '{"zh-TW":"餅乾"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte'), ('cookie', 'menu', 'cookie');
       insert into offer (id, menu_item_id, price, inventory_level, created_at) values ('latte-offer', 'latte', 100, '{"value":5}', now()), ('cookie-offer', 'cookie', 50, null, now());
       insert into catalog_item_add_on (id, catalog_item_id, add_on_catalog_item_id) values ('latte-cookie', 'latte', 'cookie');
       insert into catalog_modifier_group (id, display_name, min_selection_count, max_selection_count) values ('milk', '{"zh-TW":"奶類"}', 0, 1);
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment) values ('oat', 'milk', '{"zh-TW":"燕麥奶"}', 10);
       insert into modifier (id, menu_id, catalog_modifier_id) values ('oat-row', 'menu', 'oat');
       insert into catalog_item_modifier_group (id, catalog_item_id, catalog_modifier_group_id) values ('latte-milk', 'latte', 'milk');
       insert into delivery_platform_store (organization_id, platform, external_store_id, is_enabled) values
         ('${ORG}', 'UberEats', '${UBER_STORE}', true), ('${ORG}', 'Foodpanda', '${PANDA_STORE}', true);`,
    );
  });

  describe('沒設定平台金鑰', () => {
    it('兩個平台的 webhook 都回 404，也不建立訂單', async () => {
      const { foodpanda, uberEats } = build({});

      await expect(notifyUber(uberEats)).rejects.toMatchObject({ status: 404 });
      await expect(sendPanda(foodpanda)).rejects.toMatchObject({ status: 404 });
      await expect(
        foodpanda.updateStatus(undefined, 'order', {}),
      ).rejects.toMatchObject({ status: 404 });
      expect(await rows('select id from "order"')).toEqual([]);
      expect(get).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    });

    it('後台不列出平台，也不能設定', async () => {
      const { stores } = build({});

      expect(await stores.list(ORG)).toEqual([]);
      await expect(
        stores.update(ORG, 'UberEats', {
          externalStoreId: UBER_STORE,
          isEnabled: true,
        }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('門市沒啟用', () => {
    beforeEach(() =>
      client.exec('update delivery_platform_store set is_enabled = false'),
    );

    it('不接 Uber Eats 的單', async () => {
      await notifyUber(build().uberEats);

      expect(await rows('select id from "order"')).toEqual([]);
      expect(get).not.toHaveBeenCalled();
    });

    it('退回 foodpanda 的單', async () => {
      const res = await sendPanda(build().foodpanda);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(await rows('select id from "order"')).toEqual([]);
    });
  });

  describe('Uber Eats', () => {
    it('簽章不對就拒絕', async () => {
      await expect(
        notifyUber(build().uberEats, 'orders.notification', 'wrong'),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('以平台金額建立已付款的訂單、扣庫存，並回覆接單', async () => {
      const paid = vi.fn();
      events.on('order.paid', paid);

      await notifyUber(build().uberEats);

      const [created] = await rows('select * from "order"');
      expect(created).toMatchObject({
        customer: {
          name: '王 小',
          remark: '拿鐵：去吸管',
          telephone: '+886 2 0000 0000',
        },
        discount: '30.00',
        mode: 'pickup',
        order_number: 'UE-2A003',
        order_status: 'OrderProcessing',
        payment_method: 'UberEats',
        subtotal: '300.00',
        total: '270.00',
        user_id: null,
      });
      expect(created.payment_date).not.toBeNull();
      expect(await rows('select * from order_item')).toMatchObject([
        {
          discount: '30.00',
          menu_item_id: 'latte',
          modifiers: [{ modifierId: 'oat', priceAdjustment: '20.00' }],
          order_quantity: 2,
          unit_price: '150.00',
        },
      ]);
      expect(await rows('select * from invoice')).toMatchObject([
        { carrier_num: '/ABC1234', carrier_type: 'mobile', type: 'personal' },
      ]);
      expect(
        await rows(
          `select inventory_level from offer where id = 'latte-offer'`,
        ),
      ).toEqual([{ inventory_level: { value: 3 } }]);
      expect(await rows('select accepted_at from delivery_order')).toEqual([
        { accepted_at: expect.any(Date) },
      ]);
      expect(paid).toHaveBeenCalledWith({ orderId: created.id });
      expect(actionsSent()).toEqual(['token', 'accept']);
      expect(post.mock.lastCall?.[0]).toBe(
        'https://test-api.uber.com/v1/delivery/order/uber-order/accept',
      );
    });

    it('重送通知不會重複建單或重複接單', async () => {
      const { uberEats } = build();

      await notifyUber(uberEats);
      await notifyUber(uberEats);

      expect(await rows('select id from "order"')).toHaveLength(1);
      expect(actionsSent()).toEqual(['token', 'accept']);
    });

    it('同時收到兩次通知也只建一張單', async () => {
      const { uberEats } = build();

      await Promise.all([notifyUber(uberEats), notifyUber(uberEats)]);

      expect(await rows('select id from "order"')).toHaveLength(1);
      expect(
        await rows(
          `select inventory_level from offer where id = 'latte-offer'`,
        ),
      ).toEqual([{ inventory_level: { value: 3 } }]);
    });

    it('接單沒送成功時回 502，重送後補接單、不重複建單', async () => {
      const { uberEats } = build();
      post.mockImplementationOnce(() =>
        of({ data: { access_token: 'token', expires_in: 7200 } }),
      );
      post.mockImplementationOnce(() =>
        throwError(() => new AxiosError('timeout', 'ECONNABORTED')),
      );

      await expect(notifyUber(uberEats)).rejects.toMatchObject({ status: 502 });
      await notifyUber(uberEats);

      expect(await rows('select id from "order"')).toHaveLength(1);
      expect(actionsSent()).toEqual(['token', 'accept', 'accept']);
    });

    it.each([
      [
        '售完',
        `update offer set availability = 'SoldOut' where id = 'latte-offer'`,
        'ITEM_ISSUE',
      ],
      [
        '份數不足',
        `update offer set inventory_level = '{"value":1}' where id = 'latte-offer'`,
        'ITEM_ISSUE',
      ],
      [
        '品項已刪除',
        `delete from menu_item where id = 'latte'`,
        'ORDER_VALIDATION',
      ],
    ])('%s時婉拒，不留下訂單', async (_, change, type) => {
      await client.exec(change);

      await notifyUber(build().uberEats);

      expect(await rows('select id from "order"')).toEqual([]);
      expect(actionsSent()).toEqual(['token', 'deny']);
      expect(post.mock.lastCall?.[1]).toMatchObject({ deny_reason: { type } });
    });

    it('平台取消時整筆退款、退回庫存，重送也只退一次', async () => {
      const { uberEats } = build();
      await notifyUber(uberEats);
      await client.exec('delete from invoice');

      await notifyUber(uberEats, 'orders.failure');
      await notifyUber(uberEats, 'orders.failure');

      expect(await rows('select order_status from "order"')).toEqual([
        { order_status: 'OrderReturned' },
      ]);
      expect(await rows('select amount, channel from refund')).toEqual([
        { amount: '270.00', channel: 'manual' },
      ]);
      expect(
        await rows(
          `select inventory_level from offer where id = 'latte-offer'`,
        ),
      ).toEqual([{ inventory_level: { value: 5 } }]);
    });

    it('可取餐時通知平台，失敗的下次再送，送過不重送', async () => {
      const { platforms, uberEats } = build();
      await notifyUber(uberEats);
      await client.exec(
        `update "order" set order_status = 'OrderPickupAvailable'`,
      );
      const [{ id }] = await rows('select id from "order"');
      const event = {
        orderId: String(id),
        orderStatus: 'OrderPickupAvailable' as const,
        organizationId: ORG,
      };
      post.mockImplementationOnce(() =>
        throwError(() => new AxiosError('timeout', 'ECONNABORTED')),
      );

      await platforms.onStatusUpdated(event);
      await platforms.retryReady();
      await platforms.retryReady();

      expect(actionsSent()).toEqual(['token', 'accept', 'ready', 'ready']);
    });
  });

  describe('foodpanda', () => {
    it.each([
      ['沒帶憑證', undefined],
      ['密鑰不對', jwt({ service: 'middleware' }, { secret: 'wrong' })],
      ['不是 middleware', jwt({ service: 'other' })],
      ['演算法不對', jwt({ service: 'middleware' }, { alg: 'none' })],
      ['已過期', jwt({ exp: 1, service: 'middleware' })],
    ])('%s就拒絕', async (_, authorization) => {
      await expect(
        build().foodpanda.receive(
          authorization,
          PANDA_STORE,
          pandaOrder(),
          response() as never,
        ),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('以平台金額建立訂單，統編開公司發票，只扣店家出的折扣', async () => {
      const res = await sendPanda(build().foodpanda);

      const [created] = await rows('select * from "order"');
      expect(created).toMatchObject({
        order_number: 'FP-42',
        payment_method: 'Foodpanda',
        subtotal: '185.00',
        total: '165.00',
      });
      expect(await rows('select * from order_item')).toMatchObject([
        {
          add_ons: [{ menuItemId: 'cookie', unitPrice: '55.00' }],
          unit_price: '185.00',
        },
      ]);
      expect(await rows('select * from invoice')).toMatchObject([
        { customer_identifier: '04595257', type: 'company' },
      ]);
      expect(res.json).toHaveBeenCalledWith({
        remoteResponse: { remoteOrderId: created.id },
      });
    });

    it('店員已在平板接單，售完或份數不足也照收', async () => {
      await client.exec(
        `update offer set availability = 'SoldOut', inventory_level = '{"value":0}'`,
      );

      await sendPanda(build().foodpanda);

      expect(await rows('select id from "order"')).toHaveLength(1);
    });

    it('測試單回覆成功但不進廚房', async () => {
      const res = await sendPanda(
        build().foodpanda,
        pandaOrder({ test: true }),
      );

      expect(res.json).toHaveBeenCalledWith({
        remoteResponse: { remoteOrderId: 'panda-token' },
      });
      expect(await rows('select id from "order"')).toEqual([]);
    });

    it.each([
      [
        '對不到的品項',
        pandaOrder({
          products: [{ name: '?', quantity: '1', remoteCode: 'missing' }],
        }),
        'MENU_ACCOUNT_SETTINGS',
      ],
      ['格式不對', { token: 'only' }, 'TECHNICAL_PROBLEM'],
    ])('%s回 400', async (_, body, reason) => {
      const res = await sendPanda(build().foodpanda, body);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ reason }),
      );
      expect(await rows('select id from "order"')).toEqual([]);
    });

    it('平台取消時整筆退款', async () => {
      const { foodpanda } = build();
      await sendPanda(foodpanda);
      await client.exec('delete from invoice');
      const [{ id }] = await rows('select id from "order"');

      await foodpanda.updateStatus(jwt({ service: 'middleware' }), String(id), {
        status: 'ORDER_CANCELLED',
      });

      expect(await rows('select order_status from "order"')).toEqual([
        { order_status: 'OrderReturned' },
      ]);
    });

    it('可取餐時通知平台', async () => {
      const { foodpanda, platforms } = build();
      await sendPanda(foodpanda);
      await client.exec(
        `update "order" set order_status = 'OrderPickupAvailable'`,
      );

      await platforms.retryReady();

      expect(post.mock.calls.map(([url]) => url)).toEqual([
        'https://panda.test/v2/login',
        'https://panda.test/v2/orders/panda-token/preparation-completed',
      ]);
    });
  });

  describe('門市綁定', () => {
    it('可以改編號與開關，只列出有金鑰的平台', async () => {
      const { stores } = build({
        UBER_EATS_CLIENT_ID: 'client',
        UBER_EATS_CLIENT_SECRET: 'secret',
      });

      expect(await stores.list('other')).toEqual([
        {
          commissionRate: null,
          externalStoreId: null,
          isEnabled: false,
          menuSyncError: null,
          menuSyncedAt: null,
          platform: 'UberEats',
        },
      ]);
      expect(
        await stores.update('other', 'UberEats', {
          externalStoreId: 'second',
          isEnabled: false,
        }),
      ).toMatchObject([
        { externalStoreId: 'second', isEnabled: false, platform: 'UberEats' },
      ]);
    });

    it('抽成可以填、不給就不變、給 null 清掉，並抄到之後收的單', async () => {
      const { foodpanda, stores } = build();
      const update = async (commissionRate?: number | null) =>
        (
          await stores.update(ORG, 'Foodpanda', {
            commissionRate,
            externalStoreId: PANDA_STORE,
            isEnabled: true,
          })
        ).find(({ platform }) => platform === 'Foodpanda')?.commissionRate;

      expect(await update(33.5)).toBe(33.5);
      expect(await update()).toBe(33.5);
      await sendPanda(foodpanda);
      expect(await rows('select commission_rate from delivery_order')).toEqual([
        { commission_rate: '33.50' },
      ]);
      expect(await update(null)).toBeNull();
    });

    it('別間門市用過的編號不能再綁', async () => {
      await expect(
        build().stores.update('other', 'UberEats', {
          externalStoreId: UBER_STORE,
          isEnabled: true,
        }),
      ).rejects.toMatchObject({
        response: { code: 'deliveryPlatformStoreAlreadyBound' },
      });
    });
  });
});
