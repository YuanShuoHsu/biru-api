import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { testInvoiceMerchants } from '../../test/ecpay-merchants.js';
import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { CreateOrderRefundDto } from '../ecpay/dto/order-refund.dto.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import { IngredientPriceHistoryService } from '../inventory/ingredient-price-history.service.js';
import { InventoryTransactionsService } from '../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import { RecipesService } from '../inventory/recipes.service.js';
import { PointsService } from '../points/points.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import { OrderFiringService } from './order-firing.service.js';
import { OrderPricingService } from './order-pricing.service.js';
import { orderAccessToken } from './order-access-token.js';
import { issueOrderQrSession } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';

const ORG = 'org';
const SLUG = 'biru';
const QR_SECRET = 'qr-secret';
const FULL = {
  beans: 1000,
  cup: 100,
  dough: 1000,
  lid: 100,
  milk: 5000,
  'oat-milk': 5000,
};

describe('從下單、付款到取消與退款的食材庫存', () => {
  let client: PGlite;
  let orders: OrdersService;
  let recipes: RecipesService;
  let refunds: EcpayOrderRefundService;

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    const events = new EventEmitter2();
    const inventory = new InventoryTransactionsService(
      db,
      events,
      new IngredientPriceHistoryService(db),
    );
    const menuStock = new MenuStockService(db, events);
    const pricing = new OrderPricingService(db);
    const coupons = new CouponsService(db, pricing);
    const points = new PointsService(db, {} as never, {} as never);
    const prepEstimate = new PrepEstimateService(db);
    orders = new OrdersService(
      db,
      coupons,
      inventory,
      pricing,
      new OrderQrService(db),
      events,
      menuStock,
      prepEstimate,
      points,
      new OrderFiringService(db, events, prepEstimate),
    );
    recipes = new RecipesService(db, {} as never);
    refunds = new EcpayOrderRefundService(
      db,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      coupons,
      inventory,
      points,
      events,
      { t: (key: string) => key } as never,
      menuStock,
      {} as never,
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate "order", recipe, ingredient, menu, catalog_item, catalog_modifier_group, organization cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values ('${ORG}', 'Biru', '${SLUG}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
       insert into organization_operating_type (organization_id, operating_type) values ('${ORG}', 'direct');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', '${QR_SECRET}');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}'), ('cookie', '{"zh-TW":"餅乾"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte'), ('cookie', 'menu', 'cookie');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now()), ('cookie-offer', 'cookie', 50, now());
       insert into catalog_item_add_on (id, catalog_item_id, add_on_catalog_item_id) values ('latte-cookie', 'latte', 'cookie');
       insert into catalog_modifier_group (id, display_name, min_selection_count, max_selection_count) values
         ('milk', '{"zh-TW":"奶類"}', 0, 1),
         ('seal', '{"zh-TW":"封口"}', 0, 1);
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name, cup_seal) values
         ('oat', 'milk', '{"zh-TW":"燕麥奶"}', null),
         ('lid', 'seal', '{"zh-TW":"杯蓋"}', 'lid');
       insert into modifier (id, menu_id, catalog_modifier_id) values ('oat-row', 'menu', 'oat'), ('lid-row', 'menu', 'lid');
       insert into catalog_item_modifier_group (id, catalog_item_id, catalog_modifier_group_id) values ('latte-milk', 'latte', 'milk'), ('latte-seal', 'latte', 'seal');`,
    );
    for (const [id, level] of Object.entries(FULL))
      await client.query(
        `insert into ingredient (id, organization_id, name, unit_code, inventory_level) values ($1, $2, $3, $4, $5)`,
        [
          id,
          ORG,
          JSON.stringify({ 'zh-TW': id }),
          id === 'cup' || id === 'lid' ? 'H87' : 'GRM',
          level,
        ],
      );
    await client.exec(
      `insert into recipe (id, organization_id, menu_item_id, modifier_id, name) values
         ('latte-recipe', '${ORG}', 'latte', null, '{"zh-TW":"拿鐵"}'),
         ('cookie-recipe', '${ORG}', 'cookie', null, '{"zh-TW":"餅乾"}'),
         ('oat-recipe', '${ORG}', null, 'oat-row', '{"zh-TW":"燕麥奶"}'),
         ('cup-recipe', '${ORG}', null, null, '{"zh-TW":"熱飲杯"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('latte-beans', 'latte-recipe', 'beans', 18),
         ('latte-milk', 'latte-recipe', 'milk', 200),
         ('cookie-dough', 'cookie-recipe', 'dough', 50),
         ('oat-oat', 'oat-recipe', 'oat-milk', 30),
         ('cup-cup', 'cup-recipe', 'cup', 1),
         ('cup-lid', 'cup-recipe', 'lid', 1);
       insert into takeaway_packaging (id, organization_id, serving_temperature, cup_size, cup_seal, recipe_id)
         values ('hot-lid', '${ORG}', 'Hot', '12oz', 'lid', 'cup-recipe');`,
    );
  });

  const levels = async () =>
    Object.fromEntries(
      (
        await client.query<{ id: string; level: string }>(
          'select id, inventory_level as level from ingredient order by id',
        )
      ).rows.map(({ id, level }) => [id, Number(level)]),
    );

  const latte = (quantity: number, extra: object = {}) => ({
    addOns: [],
    menuItemId: 'latte',
    modifiers: {},
    quantity,
    ...extra,
  });

  const placeOrder = (
    items: object[],
    payment: CreateOrderDto['payment'] = 'Cash',
    idempotencyKey: string | null = null,
    overrides: Partial<CreateOrderDto> = {},
  ) =>
    orders.createOrder(
      SLUG,
      {
        customer: { name: '客人', telephone: '+886912345678' },
        invoice: { type: 'personal' },
        items,
        mode: 'counter',
        payment,
        ...overrides,
      } as CreateOrderDto,
      null,
      'zh-TW',
      idempotencyKey,
      issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value,
    );

  const pay = (orderId: string) =>
    orders.applyTransitions(SLUG, [orderId], 'OrderProcessing');

  it('依品項、加購、客製選項和外帶杯材的食譜一起扣', async () => {
    await client.exec(
      `update catalog_item set serving_temperatures = '{Hot}' where id = 'latte'`,
    );

    await placeOrder([
      latte(2, {
        addOns: [{ menuItemId: 'cookie', modifiers: {} }],
        modifiers: { milk: ['oat'], seal: ['lid'] },
        servingTemperatureLevel: 'Warm',
      }),
    ]);

    expect(await levels()).toEqual({
      beans: 1000 - 36,
      cup: 98,
      dough: 1000 - 100,
      lid: 98,
      milk: 5000 - 400,
      'oat-milk': 5000 - 60,
    });
  });

  describe('沒收到回應的訂單其實已經成立', () => {
    const changed = {
      customer: { name: '客人', telephone: '+886987654321' },
    };
    const orderCount = async () =>
      (await client.query('select id from "order"')).rows.length;

    it('改電話再送時說已經成立並給看訂單的憑證，不多下一張；換新的鍵才是再下一張', async () => {
      const { id } = await placeOrder([latte(1)], 'Cash', 'key-1');

      await expect(
        placeOrder([latte(1)], 'Cash', 'key-1', changed),
      ).rejects.toMatchObject({
        response: {
          accessToken: orderAccessToken(id),
          code: 'orderAlreadyPlaced',
          orderId: id,
        },
        status: 409,
      });
      expect(await orderCount()).toBe(1);

      await placeOrder([latte(1)], 'Cash', 'key-2', changed);
      expect(await orderCount()).toBe(2);
    });

    it('改購物車換了鍵再送時，帶著上一把鍵也認得出來', async () => {
      const { id } = await placeOrder([latte(1)], 'Cash', 'key-1');
      const resubmit = (idempotencyKey: string) =>
        placeOrder([latte(2)], 'Cash', idempotencyKey, {
          unconfirmedIdempotencyKey: 'key-1',
        });

      await expect(resubmit('key-2')).rejects.toMatchObject({
        response: { code: 'orderAlreadyPlaced', orderId: id },
      });
      expect(await orderCount()).toBe(1);

      await orders.applyTransitions(SLUG, [id], 'OrderCancelled');
      await expect(resubmit('key-2')).resolves.toBeDefined();
    });

    it('上一次沒有成立就照常下單，重送時多帶的鍵不影響認出同一張', async () => {
      const first = await placeOrder([latte(1)], 'Cash', 'key-2', {
        unconfirmedIdempotencyKey: 'never-placed',
      });
      const replayed = await placeOrder([latte(1)], 'Cash', 'key-2');

      expect(replayed.id).toBe(first.id);
      expect(await orderCount()).toBe(1);
    });

    it('先前那張已取消時，改過內容的重送只請客人再送一次', async () => {
      const { id } = await placeOrder([latte(1)], 'Cash', 'key-1');
      await orders.applyTransitions(SLUG, [id], 'OrderCancelled');

      await expect(
        placeOrder([latte(1)], 'Cash', 'key-1', changed),
      ).rejects.toMatchObject({ response: { code: 'idempotencyConflict' } });
    });
  });

  it('限量不夠時不成立訂單，也不扣任何食材', async () => {
    await client.exec(
      `update offer set inventory_level = '{"value":1}' where id = 'latte-offer'`,
    );

    await expect(
      placeOrder([
        { addOns: [], menuItemId: 'cookie', modifiers: {}, quantity: 1 },
        latte(2),
      ]),
    ).rejects.toMatchObject({
      response: { code: 'menuItemInsufficientStock' },
    });

    expect(await levels()).toEqual(FULL);
    expect((await client.query('select id from "order"')).rows).toEqual([]);
  });

  it.each([
    [
      '店員取消',
      (id: string) => orders.applyTransitions(SLUG, [id], 'OrderCancelled'),
    ],
    ['逾時未付款', (id: string) => orders.cancelOrders([id])],
  ])('%s時把食材加回', async (_, cancel) => {
    const { id } = await placeOrder([latte(2)]);
    expect(await levels()).toMatchObject({ beans: 964, milk: 4600 });

    await cancel(id);

    expect(await levels()).toEqual(FULL);
  });

  it('逾時取消後才收到付款，重新扣一次', async () => {
    const { id } = await placeOrder([latte(2)], 'Jkopay');
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration) values ('late', $1, 'aio')`,
      [id],
    );
    await orders.cancelOrders([id]);
    expect(await levels()).toEqual(FULL);

    const now = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    await expect(
      orders.recordPaymentResult({
        MerchantTradeNo: 'late',
        PaymentDate: now.slice(0, 19).replace('T', ' ').replaceAll('-', '/'),
        PaymentTypeChargeFee: '3',
        RtnCode: '1',
        RtnMsg: '交易成功',
        TradeAmt: '200',
        TradeNo: 'trade',
      }),
    ).resolves.toBe('handled');

    expect(await levels()).toEqual({ ...FULL, beans: 964, milk: 4600 });
  });

  describe('收款後退款', () => {
    const refund = (orderId: string, items?: CreateOrderRefundDto['items']) =>
      refunds.refundOrder(SLUG, orderId, { items, reasonCode: 'wrongItem' });

    it('部分退款不加回，整筆退款才加回', async () => {
      const partial = await placeOrder([latte(2)]);
      const full = await placeOrder([latte(1)]);
      await pay(partial.id);
      await pay(full.id);
      const consumed = { ...FULL, beans: 1000 - 54, milk: 5000 - 600 };
      expect(await levels()).toEqual(consumed);

      await refund(partial.id, [
        { orderItemId: partial.items[0].id, quantity: 1 },
      ]);
      expect(await levels()).toEqual(consumed);

      await refund(full.id);
      expect(await levels()).toEqual({ ...FULL, beans: 964, milk: 4600 });
    });
  });

  describe('還沒付款的限量自取訂單', () => {
    const MINUTE_MS = 60 * 1000;
    const windowOf = ({
      createdAt,
      paymentDeadline,
    }: Awaited<ReturnType<typeof orders.createOrder>>) =>
      (paymentDeadline!.getTime() - createdAt.getTime()) / MINUTE_MS;

    const placePickup = ({
      items = [latte(1)],
      userId = null,
      ...customer
    }: {
      email?: string;
      items?: object[];
      telephone?: string;
      userId?: string | null;
    } = {}) =>
      orders.createOrder(
        SLUG,
        {
          customer: { name: '客人', telephone: '+886912345678', ...customer },
          invoice: { type: 'personal' },
          items,
          mode: 'pickup',
          payment: 'Credit',
          pickupTime: new Date(
            Math.ceil(Date.now() / (15 * MINUTE_MS)) * 15 * MINUTE_MS +
              6 * 60 * MINUTE_MS,
          ).toISOString(),
        } as CreateOrderDto,
        userId,
        'zh-TW',
        null,
      );

    const refusedFor = (orderId: string) => ({
      response: { code: 'unpaidLimitedOrder', orderId },
    });

    const remaining = async () =>
      (
        await client.query<{ remaining: number }>(
          `select (inventory_level ->> 'value')::int as remaining from offer where id = 'latte-offer'`,
        )
      ).rows[0].remaining;

    beforeEach(async () => {
      await client.exec(
        `update offer set inventory_level = '{"value":3}' where id = 'latte-offer';
         insert into "user" (id, name, first_name, last_name, email) values ('member', '會員', '會', '員', 'member@example.com') on conflict do nothing;`,
      );
    });

    it('只保留 15 分鐘，沒有限量餐點的訂單維持 1 小時', async () => {
      const limited = await placePickup();
      const plain = await placePickup({
        items: [
          { addOns: [], menuItemId: 'cookie', modifiers: {}, quantity: 1 },
        ],
      });

      expect(limited).not.toHaveProperty('heldOfferStock');
      expect([limited, plain].map(windowOf)).toEqual([15, 60]);
      expect(limited.cancellableUntil).toEqual(limited.paymentDeadline);
    });

    it.each([
      ['同一支電話', {}, {}],
      [
        '同一個電子郵件，大小寫不同',
        { email: 'a@example.com', telephone: '+886911111111' },
        { email: 'A@Example.com', telephone: '+886922222222' },
      ],
      [
        '同一位會員，電話不同',
        { telephone: '+886911111111', userId: 'member' },
        { telephone: '+886922222222', userId: 'member' },
      ],
    ])('%s不能再下一張，也不多扣份數', async (_, first, second) => {
      const { id } = await placePickup(first);

      await expect(placePickup(second)).rejects.toMatchObject(refusedFor(id));
      expect(await remaining()).toBe(2);
    });

    it('自己的訂單佔住而不夠時，說的是還沒付款，別人才是份數不足', async () => {
      const { id } = await placePickup({ items: [latte(2)] });

      await expect(placePickup({ items: [latte(2)] })).rejects.toMatchObject(
        refusedFor(id),
      );
      await expect(
        placePickup({ items: [latte(2)], telephone: '+886922222222' }),
      ).rejects.toMatchObject({
        response: { code: 'menuItemInsufficientStock' },
      });
    });

    it('不夠的不是自己佔住的餐點時，照樣說份數不足', async () => {
      await client.exec(
        `update offer set inventory_level = '{"value":1}' where id = 'cookie-offer'`,
      );
      await placePickup();

      await expect(
        placePickup({
          items: [
            { addOns: [], menuItemId: 'cookie', modifiers: {}, quantity: 2 },
          ],
        }),
      ).rejects.toMatchObject({
        response: { code: 'menuItemInsufficientStock' },
      });
    });

    it.each([
      [
        '取消後',
        (id: string): Promise<unknown> => orders.cancelUnpaidOrder(id),
      ],
      [
        '付款後',
        (id: string) =>
          client.query(
            `update "order" set order_status = 'OrderProcessing', payment_date = now() where id = $1`,
            [id],
          ),
      ],
      [
        '過了付款期限',
        (id: string) =>
          client.query(
            `update "order" set created_at = created_at - interval '16 minutes' where id = $1`,
            [id],
          ),
      ],
    ])('%s可以再下一張', async (_, settle) => {
      const { id } = await placePickup();
      await settle(id);

      await expect(placePickup()).resolves.toMatchObject({
        orderStatus: 'OrderPaymentDue',
      });
    });

    it('不同客人、沒有限量餐點的訂單不受影響', async () => {
      await placePickup();

      await placePickup({ telephone: '+886922222222' });
      await placePickup({
        items: [
          { addOns: [], menuItemId: 'cookie', modifiers: {}, quantity: 1 },
        ],
      });
      expect(await remaining()).toBe(1);
    });

    it('過了 15 分鐘才列入對帳取消', async () => {
      const { id } = await placePickup();
      const candidates = async () =>
        (await orders.findOrdersToReconcile(10)).map((found) => found.id);
      const age = (minutes: number) =>
        client.query(
          `update "order" set created_at = now() - make_interval(mins => $2) where id = $1`,
          [id, minutes],
        );

      await age(14);
      expect(await candidates()).toEqual([]);
      await age(16);
      expect(await candidates()).toEqual([id]);
    });
  });

  describe('改食譜', () => {
    it('改用量後的訂單照新用量扣，先前的訂單取消時加回原本扣的量', async () => {
      const before = await placeOrder([latte(1)]);
      await recipes.updateIngredient('latte-recipe', 'latte-milk', {
        requiredQuantity: '250',
      });

      await placeOrder([latte(1)]);
      expect(await levels()).toEqual({ ...FULL, beans: 964, milk: 4550 });

      await orders.applyTransitions(SLUG, [before.id], 'OrderCancelled');
      expect(await levels()).toEqual({ ...FULL, beans: 982, milk: 4750 });
    });

    it('刪掉的材料不再扣，其他材料照扣', async () => {
      await recipes.removeIngredient('latte-recipe', 'latte-milk');

      await placeOrder([latte(1)]);

      expect(await levels()).toEqual({ ...FULL, beans: 982 });
    });

    it('一次刪多項時有一項不存在就全部不刪', async () => {
      await expect(
        recipes.removeIngredients('latte-recipe', ['latte-milk', 'missing']),
      ).rejects.toMatchObject({
        response: { code: 'recipeIngredientNotFound' },
      });
      await placeOrder([latte(1)]);
      expect(await levels()).toEqual({ ...FULL, beans: 982, milk: 4800 });

      await recipes.removeIngredients('latte-recipe', [
        'latte-beans',
        'latte-milk',
      ]);
      await placeOrder([latte(1)]);
      expect(await levels()).toEqual({ ...FULL, beans: 982, milk: 4800 });
    });
  });
});
