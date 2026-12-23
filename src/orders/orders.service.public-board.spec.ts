import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { OrdersService } from './orders.service.js';

describe('OrdersService.listPublicBoard', () => {
  let client: PGlite;
  let service: OrdersService;

  const addOrder = (id: string, orderStatus: string, paymentMethod: string) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at, fired_at)
       values ($1, '{"name":"客人"}', 'dineIn', '1', $2, $3, 'org', 100, now() - interval '1 hour', now())`,
      [id, orderStatus, paymentMethod],
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrdersService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { expectedPoints: () => Promise.resolve(new Map()) } as never,
      {} as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('overnight', 'Overnight', 'overnight', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at, fired_at) values
         ('yesterday-ready', '{"name":"客人"}', 'counter', '1', 'OrderPickupAvailable', 'Credit', 'overnight', 100, '2026-03-01 11:00:00', now()),
         ('yesterday-processing', '{"name":"客人"}', 'counter', '2', 'OrderProcessing', 'Credit', 'overnight', 100, '2026-03-01 11:30:00', now()),
         ('late-night', '{"name":"客人"}', 'counter', '3', 'OrderProcessing', 'Credit', 'overnight', 100, '2026-03-01 15:50:00', now()),
         ('after-midnight', '{"name":"客人"}', 'counter', '1', 'OrderProcessing', 'Credit', 'overnight', 100, '2026-03-01 16:10:00', now()),
         ('today', '{"name":"客人"}', 'counter', '2', 'OrderProcessing', 'Credit', 'overnight', 100, '2026-03-02 00:50:00', now());`,
    );
    await addOrder('due-cash', 'OrderPaymentDue', 'Cash');
    await addOrder('due-credit', 'OrderPaymentDue', 'Credit');
    await addOrder('processing-credit', 'OrderProcessing', 'Credit');
    await addOrder('ready-cash', 'OrderPickupAvailable', 'Cash');
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, pickup_time, created_at, fired_at) values
         ('slot-a', '{"name":"客人"}', 'pickup', '3', 'OrderProcessing', 'Credit', 'other', 100, now() + interval '1 hour', now() - interval '1 minute', now()),
         ('slot-b', '{"name":"客人"}', 'pickup', '2', 'OrderProcessing', 'Credit', 'other', 100, now() + interval '1 hour', now() - interval '2 minutes', now());`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('待付款欄和後台看板一樣只列現金單，線上付款中的單不上看板', async () => {
    const board = await service.listPublicBoard('biru');

    expect(board.map(({ orderId }) => orderId).sort()).toEqual([
      'due-cash',
      'processing-credit',
      'ready-cash',
    ]);
  });

  it('同一取餐時段的訂單依建立時間排序，每次重新整理都同一順序', async () => {
    const board = await service.listPublicBoard('other');

    expect(board.map(({ orderId }) => orderId)).toEqual(['slot-b', 'slot-a']);
  });

  it('預約單開始製作後才上看板，不看離取餐還有多久', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('scheduled', 'Scheduled', 'scheduled', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, pickup_time, fired_at) values
         ('waiting', '{"name":"客人"}', 'pickup', '1', 'OrderProcessing', 'Credit', 'scheduled', 100, now() + interval '30 minutes', null),
         ('fired-early', '{"name":"客人"}', 'pickup', '2', 'OrderProcessing', 'Credit', 'scheduled', 100, now() + interval '90 minutes', now()),
         ('ready-early', '{"name":"客人"}', 'pickup', '3', 'OrderPickupAvailable', 'Credit', 'scheduled', 100, now() + interval '100 minutes', now());`,
    );

    const board = await service.listPublicBoard('scheduled');

    expect(board.map(({ orderId }) => orderId)).toEqual([
      'fired-early',
      'ready-early',
    ]);
  });

  it.each([
    {
      at: '2026-03-02T00:30:00+08:00',
      expected: ['late-night', 'after-midnight', 'today'],
    },
    { at: '2026-03-02T09:00:00+08:00', expected: ['after-midnight', 'today'] },
  ])('$at 不顯示前一天留下、和今天同號的訂單', async ({ at, expected }) => {
    vi.useFakeTimers({ now: new Date(at), toFake: ['Date'] });

    try {
      const board = await service.listPublicBoard('overnight');

      expect(board.map(({ orderId }) => orderId)).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it('標出要把杯子交給店員的訂單，自備杯品項全部退款後不標', async () => {
    const ownCup = JSON.stringify([
      {
        customerProvidedCup: true,
        modifierGroupId: 'seal',
        modifierGroupName: '封口方式',
        modifierId: 'own-cup',
        modifierName: '自備環保杯',
        priceAdjustment: '-5.00',
      },
    ]);
    const addOns = `[{"menuItemId":"m1","menuItemName":"拿鐵","unitPrice":"95","modifiers":${ownCup}}]`;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('cups', 'Cups', 'cups', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at, fired_at) values
         ('own-cup', '{"name":"客人"}', 'counter', '1', 'OrderProcessing', 'Cash', 'cups', 95, now() - interval '5 minutes', now()),
         ('own-cup-add-on', '{"name":"客人"}', 'counter', '2', 'OrderProcessing', 'Cash', 'cups', 95, now() - interval '4 minutes', now()),
         ('store-cup', '{"name":"客人"}', 'counter', '3', 'OrderProcessing', 'Cash', 'cups', 100, now() - interval '3 minutes', now()),
         ('refunded', '{"name":"客人"}', 'counter', '4', 'OrderProcessing', 'Cash', 'cups', 195, now() - interval '2 minutes', now()),
         ('half-refunded', '{"name":"客人"}', 'counter', '5', 'OrderProcessing', 'Cash', 'cups', 190, now() - interval '1 minute', now());
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers, add_ons) values
         ('i1', 'own-cup', 'm1', '拿鐵', 1, 95, '${ownCup}', null),
         ('i2', 'own-cup-add-on', 'm2', '蛋糕', 1, 95, null, '${addOns}'),
         ('i3', 'store-cup', 'm1', '拿鐵', 1, 100, null, null),
         ('i4', 'refunded', 'm1', '拿鐵', 1, 95, '${ownCup}', null),
         ('i5', 'refunded', 'm1', '拿鐵', 1, 100, null, null),
         ('i6', 'half-refunded', 'm1', '拿鐵', 2, 95, '${ownCup}', null);
       insert into refund (id, order_id, amount, scope, channel, items, status) values
         ('r1', 'refunded', 95, 'partial', 'manual', '[{"orderItemId":"i4","quantity":1,"amount":"95","menuItemName":"拿鐵","unitPrice":"95"}]', 'refunded'),
         ('r2', 'half-refunded', 95, 'partial', 'manual', '[{"orderItemId":"i6","quantity":1,"amount":"95","menuItemName":"拿鐵","unitPrice":"95"}]', 'refunded');`,
    );

    const board = await service.listPublicBoard('cups');

    expect(
      board.map(({ customerProvidedCup, orderId }) => [
        orderId,
        customerProvidedCup,
      ]),
    ).toEqual([
      ['own-cup', true],
      ['own-cup-add-on', true],
      ['store-cup', false],
      ['refunded', false],
      ['half-refunded', true],
    ]);

    const admin = { id: 'admin', role: 'admin' };
    await expect(
      service.getOrder('cups', 'own-cup', admin, null),
    ).resolves.toMatchObject({ customerProvidedCup: true });
    await expect(
      service.getOrder('cups', 'refunded', admin, null),
    ).resolves.toMatchObject({ customerProvidedCup: false });
  });
});
