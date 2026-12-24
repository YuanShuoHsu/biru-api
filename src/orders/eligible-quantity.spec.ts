import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { seedStoreMenu } from '../../test/store-menu.js';
import { createPGlite } from '../../test/pglite.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import { menu, offer } from '../db/schema/menus.js';
import {
  order,
  orderItem,
  type OrderItemAddOnSnapshot,
  type OrderItemModifierSnapshot,
  type OrderStatus,
} from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { businessDayOf } from '../inventory/offer-daily-limit.js';

import {
  modifiersPurchasedToday,
  purchasedToday,
} from './eligible-quantity.js';
import {
  OrderPricingService,
  type ResolvedOrderItem,
} from './order-pricing.service.js';
import { PurchasedTodayService } from './purchased-today.service.js';

const modifierOf = (modifierId: string): OrderItemModifierSnapshot => ({
  modifierGroupId: 'milk',
  modifierGroupName: '奶類',
  modifierId,
  modifierName: modifierId,
  priceAdjustment: null,
});

const latteAddOn: OrderItemAddOnSnapshot = {
  menuItemId: 'latte',
  menuItemName: '拿鐵',
  unitPrice: '100',
  modifiers: [],
};

describe('限購的會員今日已買', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let sequence = 0;

  const placeOrder = async (
    menuItemId: string,
    orderQuantity: number,
    {
      addOns = [],
      createdAt = new Date(),
      modifiers = [],
      orderStatus = 'OrderProcessing',
      sellerId = 'org',
      userId = 'me',
    }: {
      addOns?: OrderItemAddOnSnapshot[];
      createdAt?: Date;
      modifiers?: OrderItemModifierSnapshot[];
      orderStatus?: OrderStatus;
      sellerId?: string;
      userId?: string;
    } = {},
  ) => {
    const id = `order-${++sequence}`;
    await db.insert(order).values({
      id,
      createdAt,
      customer: { name: userId },
      mode: 'pickup',
      orderNumber: id,
      orderStatus,
      paymentMethod: 'Credit',
      sellerId,
      subtotal: '100',
      userId,
    });
    await db.insert(orderItem).values({
      id: `${id}-item`,
      addOns,
      menuItemId,
      menuItemName: menuItemId,
      modifiers,
      orderId: id,
      orderQuantity,
      unitPrice: '100',
    });
  };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });

    for (const id of ['org', 'other'])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id],
      );
    for (const id of ['me', 'someone'])
      await client.query(
        `insert into "user" (id, name, email, first_name) values ($1, $1, $1 || '@example.com', $1)`,
        [id],
      );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: 'org', name: { 'zh-TW': '菜單' } });
    await seedStoreMenu(db as unknown as DrizzleDB, {
      items: [
        { id: 'latte', menuId: 'menu', name: { 'zh-TW': '拿鐵' } },
        { id: 'cookie', menuId: 'menu', name: { 'zh-TW': '餅乾' } },
        { id: 'tea', menuId: 'menu', name: { 'zh-TW': '紅茶' } },
      ],
      modifierGroups: [{ id: 'milk', displayName: { 'zh-TW': '奶類' } }],
      modifiers: [
        {
          id: 'oat',
          menuId: 'menu',
          catalogModifierGroupId: 'milk',
          displayName: { 'zh-TW': '燕麥奶' },
          dailyLimit: 10,
          eligibleQuantity: { maxValue: 3 },
        },
        {
          id: 'syrup',
          menuId: 'menu',
          catalogModifierGroupId: 'milk',
          displayName: { 'zh-TW': '糖漿' },
        },
      ],
    });
    await db.insert(offer).values([
      {
        id: 'offer-latte',
        dailyLimit: 10,
        eligibleQuantity: { maxValue: 4 },
        menuItemId: 'latte',
        price: '100',
      },
      { id: 'offer-cookie', menuItemId: 'cookie', price: '30' },
    ]);

    await placeOrder('latte', 1);
    await placeOrder('cookie', 2, { addOns: [latteAddOn] });
    await placeOrder('latte', 1, { orderStatus: 'OrderPaymentDue' });
    await placeOrder('latte', 5, { orderStatus: 'OrderCancelled' });
    await placeOrder('latte', 5, { orderStatus: 'OrderReturned' });
    await placeOrder('latte', 5, { orderStatus: 'OrderProblem' });
    await placeOrder('latte', 5, { userId: 'someone' });
    await placeOrder('latte', 5, { sellerId: 'other' });
    await placeOrder('tea', 2, { modifiers: [modifierOf('oat')] });
    await placeOrder('tea', 1, {
      addOns: [
        {
          menuItemId: 'tea',
          menuItemName: '紅茶',
          unitPrice: '50',
          modifiers: [modifierOf('oat'), modifierOf('syrup')],
        },
      ],
    });
    await placeOrder('tea', 5, {
      modifiers: [modifierOf('oat')],
      orderStatus: 'OrderCancelled',
    });
    await placeOrder('latte', 5, {
      createdAt: new Date(
        businessDayOf(openingCalendar(null, [])).startOf(Date.now()).getTime() -
          60_000,
      ),
    });
  });

  afterAll(async () => {
    await client.close();
  });

  it('只算自己在這間門市今天成立的訂單，加購品照品項數量計，不含取消、付款失敗與全額退款', async () => {
    await expect(
      purchasedToday(db as unknown as DrizzleDB, 'org', 'me', [
        'latte',
        'cookie',
      ]),
    ).resolves.toEqual(
      new Map([
        ['latte', 4],
        ['cookie', 2],
      ]),
    );
  });

  it('下單交易內以今日已買重新檢查，已買滿就擋下', async () => {
    const service = new OrderPricingService(db as unknown as DrizzleDB);
    const line = (
      menuItemId: string,
      orderQuantity = 1,
    ): ResolvedOrderItem => ({
      addOns: [],
      basePrice: '100.00',
      catalogItemId: menuItemId,
      comboMenuSectionIds: null,
      cupSeal: null,
      id: menuItemId,
      leadTimeMinutes: 0,
      menuItemId,
      menuItemName: menuItemId,
      menuSectionIds: [],
      modifiers: [],
      orderQuantity,
      prepaidOwnCupCount: 0,
      prepaidUnitPrice: null,
      priceCurrency: 'TWD',
      promotions: [],
      servingTemperatureLevel: null,
      sweetnessLevel: null,
      unitPrice: '100',
    });

    await expect(
      service.assertMemberEligibleQuantities(
        db as unknown as DrizzleDB,
        'org',
        [line('latte')],
        'me',
      ),
    ).rejects.toMatchObject({
      response: { code: 'memberEligibleQuantityExceeded' },
    });
    await expect(
      service.assertMemberEligibleQuantities(
        db as unknown as DrizzleDB,
        'org',
        [line('latte', 4)],
        'newcomer',
      ),
    ).resolves.toBeUndefined();
    await expect(
      service.assertMemberEligibleQuantities(
        db as unknown as DrizzleDB,
        'org',
        [line('cookie', 9)],
        'me',
      ),
    ).resolves.toBeUndefined();
  });

  it('會員查詢今天在門市已買的份數，只列限購品項', async () => {
    const service = new PurchasedTodayService(db as unknown as DrizzleDB);

    await expect(service.findForUser('me', 'org')).resolves.toEqual([
      { menuItemId: 'latte', quantity: 4 },
    ]);
    await expect(service.findForUser('newcomer', 'org')).resolves.toEqual([]);
  });

  it('選項以選了它的品項與加購份數合計，不含取消的訂單', async () => {
    await expect(
      modifiersPurchasedToday(db as unknown as DrizzleDB, 'org', 'me', [
        'oat',
        'syrup',
      ]),
    ).resolves.toEqual(
      new Map([
        ['oat', 3],
        ['syrup', 1],
      ]),
    );
  });

  it('下單交易內以今日已買重新檢查選項限購', async () => {
    const service = new OrderPricingService(db as unknown as DrizzleDB);
    const line = (orderQuantity: number): ResolvedOrderItem => ({
      addOns: [],
      basePrice: '30.00',
      catalogItemId: 'tea',
      comboMenuSectionIds: null,
      cupSeal: null,
      id: 'tea',
      leadTimeMinutes: 0,
      menuItemId: 'tea',
      menuItemName: '紅茶',
      menuSectionIds: [],
      modifiers: [modifierOf('oat')],
      orderQuantity,
      prepaidOwnCupCount: 0,
      prepaidUnitPrice: null,
      priceCurrency: 'TWD',
      promotions: [],
      servingTemperatureLevel: null,
      sweetnessLevel: null,
      unitPrice: '50',
    });

    await expect(
      service.assertMemberEligibleQuantities(
        db as unknown as DrizzleDB,
        'org',
        [line(1)],
        'me',
      ),
    ).rejects.toMatchObject({
      response: { code: 'memberEligibleQuantityExceeded' },
    });
    await expect(
      service.assertMemberEligibleQuantities(
        db as unknown as DrizzleDB,
        'org',
        [line(3)],
        'newcomer',
      ),
    ).resolves.toBeUndefined();
  });

  it('會員查詢今天在門市已買的選項份數，只列限購選項', async () => {
    const service = new PurchasedTodayService(db as unknown as DrizzleDB);

    await expect(service.findModifiersForUser('me', 'org')).resolves.toEqual([
      { modifierId: 'oat', quantity: 3 },
    ]);
    await expect(
      service.findModifiersForUser('newcomer', 'org'),
    ).resolves.toEqual([]);
  });
});
