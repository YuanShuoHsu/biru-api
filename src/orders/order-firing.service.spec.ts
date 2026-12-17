import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ORDER_UPDATED_EVENT } from '../events/order-updated.event.js';

import { fireAtOf, firingSet } from './order-firing.js';
import { OrderFiringService } from './order-firing.service.js';
import type { PrepEstimateService } from './prep-estimate.service.js';

const paidAt = new Date('2026-12-17T02:00:00Z');

describe('fireAtOf', () => {
  it('沒有取餐時間的訂單付款時就開火', () => {
    expect(fireAtOf(null, 40, paidAt)).toEqual(paidAt);
  });

  it('預約單在取餐時間前預估製作分鐘數開火', () => {
    expect(fireAtOf(new Date('2026-12-17T05:00:00Z'), 40, paidAt)).toEqual(
      new Date('2026-12-17T04:20:00Z'),
    );
  });

  it('預估製作分鐘數少於自取前置時間時，至少提前自取前置時間', () => {
    expect(fireAtOf(new Date('2026-12-17T05:00:00Z'), 5, paidAt)).toEqual(
      new Date('2026-12-17T04:45:00Z'),
    );
  });

  it('付款時已過開火時間就立即開火', () => {
    const fireAt = fireAtOf(new Date('2026-12-17T02:20:00Z'), 40, paidAt);

    expect(fireAt).toEqual(paidAt);
    expect(firingSet(fireAt, paidAt)).toEqual({
      fireAt: paidAt,
      firedAt: paidAt,
    });
  });

  it('開火時間還沒到時先不記開火', () => {
    expect(firingSet(new Date('2026-12-17T04:20:00Z'), paidAt)).toEqual({
      fireAt: new Date('2026-12-17T04:20:00Z'),
      firedAt: null,
    });
  });
});

describe('OrderFiringService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const eventEmitter = new EventEmitter2();
  const emit = vi.spyOn(eventEmitter, 'emit');
  const orderPrepMinutesWith = vi.fn().mockResolvedValue(40);
  let service: OrderFiringService;

  const addOrder = (
    id: string,
    {
      fireAt = '2026-12-17 01:59:00',
      firedAt = null,
      orderStatus = 'OrderProcessing',
      pickupTime = null,
      sellerId = 'org',
    }: {
      fireAt?: string | null;
      firedAt?: string | null;
      orderStatus?: string;
      pickupTime?: string | null;
      sellerId?: string;
    } = {},
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, payment_date, pickup_time, seller_id, subtotal, fire_at, fired_at)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', '2026-12-17 01:00:00', $3, $4, 100, $5, $6)`,
      [id, orderStatus, pickupTime, sellerId, fireAt, firedAt],
    );

  const firingOf = async (ids: string[]) =>
    Object.fromEntries(
      (
        await db
          .select({
            id: order.id,
            fireAt: order.fireAt,
            firedAt: order.firedAt,
          })
          .from(order)
          .where(inArray(order.id, ids))
      ).map(({ id, ...firing }) => [id, firing]),
    );

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrderFiringService(db as unknown as DrizzleDB, eventEmitter, {
      orderPrepMinutesWith,
    } as unknown as PrepEstimateService);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );

    await addOrder('due');
    await addOrder('later', { fireAt: '2026-12-17 02:01:00' });
    await addOrder('fired', { firedAt: '2026-12-17 01:30:00' });
    await addOrder('unscheduled', { fireAt: null });
    await addOrder('ready', { orderStatus: 'OrderPickupAvailable' });
    await addOrder('elsewhere', { sellerId: 'other' });
    for (const status of ['pending', 'refunded', 'settling', 'settled'])
      await addOrder(`refund-${status}`);
    await client.exec(
      `insert into refund (id, order_id, amount, scope, channel, status) values
         ('r1', 'refund-pending', 100, 'full', 'ecpay', 'pending'),
         ('r2', 'refund-refunded', 100, 'full', 'ecpay', 'refunded'),
         ('r3', 'refund-settling', 100, 'full', 'ecpay', 'settling'),
         ('r4', 'refund-settled', 40, 'partial', 'ecpay', 'settled');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只開火本店到時間、還在製作中且沒有退款進行中的訂單，重複執行不會重複開火', async () => {
    emit.mockClear();

    await service.fireDue('org', paidAt);
    await service.fireDue('org', new Date('2026-12-17T02:00:30Z'));

    const firing = await firingOf([
      'due',
      'later',
      'fired',
      'unscheduled',
      'ready',
      'elsewhere',
      'refund-pending',
      'refund-refunded',
      'refund-settling',
      'refund-settled',
    ]);
    expect(firing.due.firedAt).toEqual(paidAt);
    expect(firing['refund-settled'].firedAt).toEqual(paidAt);
    expect(firing.fired.firedAt).toEqual(new Date('2026-12-17T01:30:00Z'));
    for (const id of [
      'later',
      'unscheduled',
      'ready',
      'elsewhere',
      'refund-pending',
      'refund-refunded',
      'refund-settling',
    ])
      expect(firing[id].firedAt).toBeNull();

    expect(emit.mock.calls).toEqual(
      expect.arrayContaining([
        [ORDER_UPDATED_EVENT, { orderId: 'due', organizationId: 'org' }],
        [
          ORDER_UPDATED_EVENT,
          { orderId: 'refund-settled', organizationId: 'org' },
        ],
      ]),
    );
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('不指定門市時開火每家店到時間的訂單', async () => {
    await service.fireDue(undefined, paidAt);

    expect((await firingOf(['elsewhere'])).elsewhere.firedAt).toEqual(paidAt);
  });

  it('付款時記下開火時間，預約單依含排隊的預估製作分鐘數往前推', async () => {
    await addOrder('paid-now', { fireAt: null });
    await addOrder('paid-scheduled', {
      fireAt: null,
      pickupTime: '2026-12-17 05:00:00',
    });
    orderPrepMinutesWith.mockClear();

    const scheduled = await db.transaction((tx) =>
      service.schedule(
        tx as unknown as DrizzleDB,
        [
          { id: 'paid-now', pickupTime: null, sellerId: 'org' },
          {
            id: 'paid-scheduled',
            pickupTime: new Date('2026-12-17T05:00:00Z'),
            sellerId: 'org',
          },
        ],
        paidAt,
      ),
    );

    expect(scheduled).toEqual([
      expect.objectContaining({
        id: 'paid-now',
        fireAt: paidAt,
        firedAt: paidAt,
      }),
      expect.objectContaining({
        id: 'paid-scheduled',
        fireAt: new Date('2026-12-17T04:20:00Z'),
        firedAt: null,
      }),
    ]);
    expect(orderPrepMinutesWith).toHaveBeenCalledOnce();
    expect(orderPrepMinutesWith).toHaveBeenCalledWith('org', 'paid-scheduled');
  });
});

describe('order.fire_at 回填', () => {
  const backfill = readFileSync('./drizzle/0353_order_fire_at.sql', 'utf8')
    .split('--> statement-breakpoint')
    .find((statement) => statement.trim().startsWith('UPDATE'))!;

  it('已付款且已進入製作中之後的既有訂單以付款時間視為已開火', async () => {
    const client = createPGlite();
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    for (const [id, orderStatus, paymentDate] of [
      ['processing', 'OrderProcessing', '2026-12-17 01:00:00'],
      ['ready', 'OrderPickupAvailable', '2026-12-17 01:00:00'],
      ['delivered', 'OrderDelivered', '2026-12-17 01:00:00'],
      ['returned', 'OrderReturned', '2026-12-17 01:00:00'],
      ['due', 'OrderPaymentDue', null],
      ['cancelled', 'OrderCancelled', null],
      ['problem', 'OrderProblem', '2026-12-17 01:00:00'],
    ])
      await client.query(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, payment_date, seller_id, subtotal)
         values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', $3, 'org', 100)`,
        [id, orderStatus, paymentDate],
      );

    await client.exec(backfill);

    const { rows } = await client.query<{
      fire_at: string | null;
      fired_at: string | null;
      id: string;
    }>(
      `select id, fire_at::text, fired_at::text from "order" where fired_at is not null and fire_at = fired_at order by id`,
    );
    expect(rows.map(({ id }) => id)).toEqual([
      'delivered',
      'processing',
      'ready',
      'returned',
    ]);
    expect(rows[0].fired_at).toBe('2026-12-17 01:00:00');
    await client.close();
  }, 60_000);
});
