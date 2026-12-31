import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';
import { OrderStatsService } from './order-stats.service.js';

describe('OrderStatsService', () => {
  let client: PGlite;
  let service: OrderStatsService;

  const query = {
    since: '2026-10-02T00:00:00+08:00',
    bucketUnit: 'day' as const,
    bucketSize: 1,
    bucketCount: 1,
  };

  const addOrder = (
    id: string,
    orderDate: string,
    {
      orderStatus = 'OrderDelivered',
      paymentDate = null,
      sellerId = 'org',
      subtotal = 100,
    }: {
      orderStatus?: string;
      paymentDate?: string | null;
      sellerId?: string;
      subtotal?: number;
    } = {},
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, payment_date)
       values ($1, '{"name":"客人"}', 'counter', '1', $2, 'Cash', $3, $6, $4::timestamptz at time zone 'UTC', $5::timestamptz at time zone 'UTC')`,
      [id, orderStatus, sellerId, orderDate, paymentDate, subtotal],
    );

  const addRefund = (
    id: string,
    orderId: string,
    createdAt: string,
    status = 'refunded',
    amount = 100,
  ) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, created_at)
       values ($1, $2, $5, 'full', 'manual', $3, $4::timestamptz at time zone 'UTC')`,
      [id, orderId, status, createdAt, amount],
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrderStatsService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('退款率分子只算本期計入、且已確認退款的訂單，不受退款日影響', async () => {
    await addOrder('yesterday', '2026-10-01T02:00:00Z');
    await addRefund('r-yesterday', 'yesterday', '2026-10-02T03:00:00Z');
    await addOrder('kept', '2026-10-02T02:00:00Z');
    await addOrder('refunded', '2026-10-02T02:00:00Z');
    await addRefund('r-refunded-1', 'refunded', '2026-10-02T04:00:00Z');
    await addRefund('r-refunded-2', 'refunded', '2026-10-02T05:00:00Z');
    await addOrder('later', '2026-10-02T02:00:00Z');
    await addRefund('r-later', 'later', '2026-10-05T03:00:00Z');
    await addOrder('paid-today', '2026-10-01T02:00:00Z', {
      paymentDate: '2026-10-02T02:00:00Z',
    });
    await addRefund('r-paid-today', 'paid-today', '2026-10-03T03:00:00Z');
    await addOrder('pending', '2026-10-02T02:00:00Z');
    await addRefund('r-pending', 'pending', '2026-10-02T03:00:00Z', 'pending');
    await addOrder('cancelled', '2026-10-02T02:00:00Z', {
      orderStatus: 'OrderCancelled',
    });
    await addRefund('r-cancelled', 'cancelled', '2026-10-02T03:00:00Z');
    await addOrder('other', '2026-10-02T02:00:00Z', { sellerId: 'other' });
    await addRefund('r-other', 'other', '2026-10-02T03:00:00Z');

    const stats = await service.getStats('biru', query, false);

    expect(stats.buckets[0].orders).toBe(5);
    expect(stats.refundedOrders).toBe(3);
    expect(stats.refundedPeriodOrders).toBe(3);
  });

  it('淨營收取到分，不留下訂單金額減退款的浮點誤差', async () => {
    await addOrder('cents', '2026-10-09T02:00:00Z', {
      sellerId: 'other',
      subtotal: 100.3,
    });
    await addOrder('cents-before', '2026-10-08T02:00:00Z', {
      sellerId: 'other',
      subtotal: 100.3,
    });
    await addRefund(
      'r-cents-before',
      'cents-before',
      '2026-10-08T03:00:00Z',
      'refunded',
      50.1,
    );
    await addRefund(
      'r-cents',
      'cents',
      '2026-10-09T03:00:00Z',
      'refunded',
      50.1,
    );

    const stats = await service.getStats(
      'other',
      { ...query, since: '2026-10-09T00:00:00+08:00' },
      true,
    );

    expect(stats.buckets[0].revenue).toBe(50.2);
    expect(stats.previous.revenue).toBe(50.2);
  });

  it('買預購券與退券不算門市的業績，兌換時才以付費券的售價計入', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('prepaid', 'Prepaid', 'prepaid', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100)`,
    );
    for (const id of ['meal', 'voucher']) {
      await addOrder(id, '2026-10-02T02:00:00Z', { sellerId: 'prepaid' });
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
         values ($1, $1, $1, $1, 5, 20)`,
        [id],
      );
      await addRefund(`r-${id}`, id, '2026-10-02T03:00:00Z');
      await client.query(`update refund set items = $2 where order_id = $1`, [
        id,
        JSON.stringify([{ menuItemName: id, orderItemId: id, quantity: 2 }]),
      ]);
    }
    await client.exec(
      `update "order" set prepaid_plan_id = 'plan' where id = 'voucher'`,
    );
    const revenueOf = async () => {
      const { buckets } = await service.getStats('prepaid', query, true);

      return buckets.map(({ revenue }) => revenue);
    };
    const [before, ...rest] = await revenueOf();
    await client.exec(
      `insert into prepaid_purchase (order_id, gift_quantity) values ('voucher', 1);
       insert into prepaid_ticket (id, order_id, type, status, redemption_item_id, redeemed_at) values
         ('paid', 'voucher', 'paid', 'redeemed', 'meal', '2026-10-02T04:00:00'),
         ('gift', 'voucher', 'gift', 'redeemed', 'meal', '2026-10-02T04:00:00');`,
    );
    expect(await revenueOf()).toEqual([before! + 20, ...rest]);

    await client.exec(
      `insert into prepaid_ticket (id, order_id, type, replaces_ticket_id, created_at) values ('paid-new', 'voucher', 'replacement', 'paid', '2026-10-02T05:00:00')`,
    );
    expect(await revenueOf()).toEqual([before, ...rest]);

    const stats = await service.getStats('prepaid', query, false);

    expect(stats.buckets[0].orders).toBe(1);
    expect(stats.modes).toEqual([{ mode: 'counter', orders: 1 }]);
    expect(stats.hourlyOrders[10]).toBe(1);
    expect(stats.refundedItems).toEqual([
      { menuItemId: 'meal', menuItemName: 'meal', quantity: 2 },
    ]);
  });
});
