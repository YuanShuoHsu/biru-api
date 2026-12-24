import { NotFoundException } from '@nestjs/common';

import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';
import { PrepEstimateService } from './prep-estimate.service.js';

describe('PrepEstimateService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PrepEstimateService;

  const addOrder = async (
    id: string,
    orderStatus: string,
    items: { addOns?: string[]; menuItemId: string }[],
    { pickupTime = null, sellerId = 'org' } = {} as {
      pickupTime?: Date | null;
      sellerId?: string;
    },
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, pickup_time, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Credit', $3, $4, 100)`,
      [id, orderStatus, pickupTime?.toISOString() ?? null, sellerId],
    );
    for (const [index, { addOns = [], menuItemId }] of items.entries())
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, add_ons)
         values ($1, $2, $3, $3, 1, 100, $4)`,
        [
          `${id}-${index}`,
          id,
          menuItemId,
          JSON.stringify(
            addOns.map((addOnId) => ({
              menuItemId: addOnId,
              menuItemName: addOnId,
              modifiers: [],
              unitPrice: '10',
            })),
          ),
        ],
      );
  };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PrepEstimateService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('busy', 'Busy', 'busy', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values
         ('latte', '{"zh-TW":"拿鐵"}'),
         ('cake', '{"zh-TW":"蛋糕"}');
       insert into menu_item (id, menu_id, catalog_item_id) values
         ('latte', 'menu', 'latte'),
         ('cake', 'menu', 'cake');
       insert into offer (id, menu_item_id, price, delivery_lead_time_minutes, created_at) values
         ('latte-offer', 'latte', 100, 7, now()),
         ('cake-offer', 'cake', 100, 20, now());`,
    );

    await addOrder('making-with-cake', 'OrderProcessing', [
      { addOns: ['cake'], menuItemId: 'latte' },
    ]);
    await addOrder('making-latte', 'OrderProcessing', [
      { menuItemId: 'latte' },
    ]);
    await addOrder('unpaid', 'OrderPaymentDue', [{ menuItemId: 'cake' }]);
    await addOrder('ready', 'OrderPickupAvailable', [{ menuItemId: 'cake' }]);
    await addOrder('later', 'OrderProcessing', [{ menuItemId: 'cake' }], {
      pickupTime: new Date(Date.now() + 3 * 60 * 60 * 1000),
    });
    await addOrder('stale', 'OrderProcessing', [{ menuItemId: 'cake' }], {
      pickupTime: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at)
       values ('stale-walk-in', '{"name":"客人"}', 'counter', '1', 'OrderProcessing', 'Cash', 'org', 100, $1)`,
      [new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()],
    );
    await addOrder('other-store', 'OrderProcessing', [{ menuItemId: 'cake' }], {
      sellerId: 'other',
    });
    for (const [index, minutesAgo] of [40, 20, 16, 12, 8, 4].entries())
      await client.query(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, ready_at)
         values ($1, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'other', 100, $2, $3)`,
        [
          `other-ready-${index}`,
          new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(),
        ],
      );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只計入本店看板時間窗內製作中、取餐時間已近的訂單，並進位到 5 分鐘', async () => {
    await expect(service.findBySlug('biru')).resolves.toEqual({
      basis: 'leadTime',
      estimatedMinutes: 50,
      queuedOrders: 2,
    });
  });

  it('帶本單備餐時間時，估算與下單驗證用同一個製作時間', async () => {
    await expect(service.findBySlug('biru', 30)).resolves.toEqual({
      basis: 'leadTime',
      estimatedMinutes: 65,
      queuedOrders: 2,
    });
    await expect(service.findBySlug('biru', 5)).resolves.toEqual({
      basis: 'leadTime',
      estimatedMinutes: 50,
      queuedOrders: 2,
    });
  });

  it('下單驗證以本單製作時間加上佇列', async () => {
    await expect(service.prepMinutesWith('org', 30)).resolves.toBe(65);
  });

  it('付款交易內估算本單時，以本單品項的備餐時間加上佇列，不把已轉製作中的本單算進佇列', async () => {
    const expected = await service.prepMinutesWith('org', 20);

    await expect(
      db.transaction(async (tx) => {
        await tx
          .update(schema.order)
          .set({ orderStatus: 'OrderProcessing' })
          .where(eq(schema.order.id, 'unpaid'));
        try {
          return await service.orderPrepMinutesWith(
            tx as unknown as DrizzleDB,
            'org',
            'unpaid',
          );
        } finally {
          await tx
            .update(schema.order)
            .set({ orderStatus: 'OrderPaymentDue' })
            .where(eq(schema.order.id, 'unpaid'));
        }
      }),
    ).resolves.toBe(expected);
  });

  it('近 30 分鐘出餐達 5 張時，排隊訂單以實際出餐速率估算', async () => {
    await expect(service.findBySlug('other')).resolves.toEqual({
      basis: 'observed',
      estimatedMinutes: 20,
      queuedOrders: 1,
    });
    await expect(service.prepMinutesWith('other', 30)).resolves.toBeCloseTo(34);
  });

  it('出餐速率只取最近 20 張出餐的訂單', async () => {
    await addOrder('busy-making', 'OrderProcessing', [], { sellerId: 'busy' });
    for (const minutesAgo of [
      29,
      ...Array.from({ length: 20 }, (_, i) => i + 1),
    ])
      await client.query(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, ready_at)
         values ($1, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'busy', 100, $2, $3)`,
        [
          `busy-ready-${minutesAgo}`,
          new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(),
        ],
      );

    await expect(service.prepMinutesWith('busy', 30)).resolves.toBeCloseTo(31);
  });

  it.each([
    ['從開始製作起算，不含付款後等到開工的時間', 'started', 2, 32],
    ['還沒到開工時間就做完時從付款起算，不當成沒花時間', 'early', -60, 35],
  ])(
    '預約單的出餐速率%s',
    async (_, sellerId, fireAtMinutesBeforeReady, expected) => {
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
           ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [sellerId],
      );
      await addOrder(`${sellerId}-making`, 'OrderProcessing', [], { sellerId });
      for (const minutesAgo of [25, 20, 15, 10, 5]) {
        const readyAt = Date.now() - minutesAgo * 60 * 1000;
        const fireAt = readyAt - fireAtMinutesBeforeReady * 60 * 1000;
        await client.query(
          `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, fire_at, fired_at, ready_at)
           values ($1, '{"name":"客人"}', 'pickup', '1', 'OrderDelivered', 'Credit', $2, 100, $3, $4, $5, $6)`,
          [
            `${sellerId}-ready-${minutesAgo}`,
            sellerId,
            new Date(readyAt - 3 * 60 * 60 * 1000).toISOString(),
            new Date(fireAt).toISOString(),
            new Date(Math.min(fireAt, readyAt)).toISOString(),
            new Date(readyAt).toISOString(),
          ],
        );
      }

      await expect(service.prepMinutesWith(sellerId, 30)).resolves.toBeCloseTo(
        expected,
      );
    },
  );

  it('各品項回估算採用的備餐時間，與近 14 天本店非預約已出餐訂單的製作時間中位數', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('timed', 'Timed', 'timed', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('timed-menu', 'timed', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name, created_at) values
         ('mocha', '{"zh-TW":"摩卡"}', now() - interval '3 minutes'),
         ('scone', '{"zh-TW":"司康"}', now() - interval '2 minutes'),
         ('tea', '{"zh-TW":"紅茶"}', now() - interval '1 minute');
       insert into menu_item (id, menu_id, catalog_item_id, created_at) values
         ('mocha', 'timed-menu', 'mocha', now() - interval '3 minutes'),
         ('scone', 'timed-menu', 'scone', now() - interval '2 minutes'),
         ('tea', 'timed-menu', 'tea', now() - interval '1 minute');
       insert into offer (id, menu_item_id, price, delivery_lead_time_minutes, created_at) values
         ('mocha-offer', 'mocha', 100, 20, now());`,
    );
    // 名稱讀品牌目錄
    await client.exec(
      `update catalog_item set name = '{"zh-TW":"錫蘭紅茶"}' where id = 'tea'`,
    );
    const addReady = async (
      id: string,
      menuItemIds: string[],
      {
        daysAgo = 1,
        minutes = 10,
        reserved = false,
        readyAt = true,
        sellerId = 'timed',
      } = {},
    ) => {
      const ready = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
      await client.query(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, pickup_time, ready_at)
         values ($1, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', $2, 100, $3, $4, $5)`,
        [
          id,
          sellerId,
          new Date(ready.getTime() - minutes * 60 * 1000).toISOString(),
          reserved ? ready.toISOString() : null,
          readyAt ? ready.toISOString() : null,
        ],
      );
      for (const [index, menuItemId] of menuItemIds.entries())
        await client.query(
          `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
           values ($1, $2, $3, $3, 1, 100)`,
          [`${id}-${index}`, id, menuItemId],
        );
    };
    for (const [index, minutes] of [10, 12, 14, 16, 18].entries())
      await addReady(`timed-${index}`, ['mocha', 'scone'], {
        daysAgo: index + 1,
        minutes,
      });
    await addReady('timed-scone', ['scone', 'scone'], { minutes: 20 });
    await addReady('timed-tea', ['tea'], { minutes: 3 });
    await addReady('timed-old', ['mocha', 'tea'], { daysAgo: 15, minutes: 90 });
    await addReady('timed-unready', ['mocha', 'tea'], { readyAt: false });
    await addReady('timed-reserved', ['mocha', 'tea'], {
      minutes: 90,
      reserved: true,
    });
    await addReady('timed-elsewhere', ['mocha', 'tea'], {
      minutes: 90,
      sellerId: 'other',
    });

    await expect(service.findPrepTimesBySlug('timed')).resolves.toEqual([
      {
        leadTimeMinutes: 20,
        medianMinutes: 14,
        menuItemId: 'mocha',
        name: { 'zh-TW': '摩卡' },
        sampleSize: 5,
      },
      {
        leadTimeMinutes: 15,
        medianMinutes: 15,
        menuItemId: 'scone',
        name: { 'zh-TW': '司康' },
        sampleSize: 6,
      },
      {
        leadTimeMinutes: 15,
        medianMinutes: null,
        menuItemId: 'tea',
        name: { 'zh-TW': '錫蘭紅茶' },
        sampleSize: 1,
      },
    ]);
    await expect(service.findPrepTimesBySlug('missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('自備杯品項照常計入等候時間，整張都是自備杯的訂單也排隊', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('cups', 'Cups', 'cups', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal) values
         ('cup-waiting', '{"name":"客人"}', 'pickup', '1', 'OrderProcessing', 'Cash', 'cups', 100),
         ('cup-mixed', '{"name":"客人"}', 'pickup', '2', 'OrderProcessing', 'Cash', 'cups', 200);
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers) values
         ('waiting-cake', 'cup-waiting', 'cake', 'cake', 1, 95, '[{"modifierGroupId":"g","modifierGroupName":"封口","modifierId":"own","modifierName":"自備杯","priceAdjustment":"-5.00","customerProvidedCup":true}]'),
         ('mixed-cake', 'cup-mixed', 'cake', 'cake', 1, 95, '[{"modifierGroupId":"g","modifierGroupName":"封口","modifierId":"own","modifierName":"自備杯","priceAdjustment":"-5.00","customerProvidedCup":true}]'),
         ('mixed-latte', 'cup-mixed', 'latte', 'latte', 1, 100, null);`,
    );

    await expect(service.prepMinutesWith('cups', 30)).resolves.toBe(70);
  });

  it('找不到門市時回 404', async () => {
    await expect(service.findBySlug('missing')).rejects.toThrow(
      NotFoundException,
    );
  });
});
