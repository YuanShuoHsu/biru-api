import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ORDER_FIRED_EVENT } from '../events/order-fired.event.js';
import type { MailsService } from '../mails/mails.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import { PointsService } from '../points/points.service.js';

import { OrderFiringService } from './order-firing.service.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService 訂單狀態轉換', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: OrdersService;
  const eventEmitter = new EventEmitter2();
  const emit = vi.spyOn(eventEmitter, 'emit');

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrdersService(
      db as unknown as DrizzleDB,
      { revokeUnearnedSpendCoupons: vi.fn() } as never,
      {
        consume: vi
          .fn()
          .mockResolvedValue({ lowStock: [], offerStockChanged: false }),
        lockHeldStock: vi.fn(),
        restoreAll: vi.fn().mockResolvedValue(false),
      } as never,
      {} as never,
      {} as never,
      eventEmitter,
      {
        refresh: vi.fn(),
        resetDailyLimits: vi.fn().mockResolvedValue(undefined),
      } as never,
      {} as never,
      new PointsService(
        db as unknown as DrizzleDB,
        {} as MailsService,
        new MemberTiersService(db as unknown as DrizzleDB),
      ),
      new OrderFiringService(db as unknown as DrizzleDB, new EventEmitter2(), {
        orderPrepMinutesWith: vi.fn().mockResolvedValue(10),
      } as never),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate "order" cascade');
    emit.mockClear();
  });

  const addOrder = (
    id: string,
    orderStatus: string,
    pickupInMinutes: number | null = null,
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, pickup_time, created_at)
       values ($1, '{"name":"客人"}', 'pickup', $1, $2, 'Cash', $1, 'org', 100,
         (now() at time zone 'UTC') + make_interval(mins => $3::int), now())`,
      [id, orderStatus, pickupInMinutes],
    );

  const firedAtOf = async (id: string) =>
    (
      await db
        .select({ firedAt: order.firedAt })
        .from(order)
        .where(eq(order.id, id))
    )[0].firedAt;

  const firedEvents = () =>
    emit.mock.calls.filter(([event]) => event === ORDER_FIRED_EVENT);

  it('付款時就開火的訂單在交易後送出開火事件', async () => {
    await addOrder('o1', 'OrderPaymentDue');

    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');

    expect(await firedAtOf('o1')).not.toBeNull();
    expect(firedEvents()).toEqual([
      [ORDER_FIRED_EVENT, { orderId: 'o1', organizationId: 'org' }],
    ]);
  });

  it('還沒到開火時間的預約單付款時不送開火事件', async () => {
    await addOrder('o1', 'OrderPaymentDue', 180);

    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');

    expect(await firedAtOf('o1')).toBeNull();
    expect(firedEvents()).toEqual([]);
  });

  it('現金預約單退回待付款後重新付款且立即開火時，再送一次開火事件', async () => {
    await addOrder('o1', 'OrderPaymentDue', 180);
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');
    await service.applyTransitions('biru', ['o1'], 'OrderPaymentDue');
    await client.query(
      `update "order" set pickup_time = (now() at time zone 'UTC') + interval '5 minutes' where id = 'o1'`,
    );

    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');

    expect(firedEvents()).toEqual([
      [ORDER_FIRED_EVENT, { orderId: 'o1', organizationId: 'org' }],
    ]);
  });

  it('有退款的現金單不能退回待付款', async () => {
    await addOrder('o1', 'OrderPaymentDue');
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status) values ('r1', 'o1', 50, 'partial', 'manual', 'refunded')`,
    );

    await expect(
      service.applyTransitions('biru', ['o1'], 'OrderPaymentDue'),
    ).rejects.toThrow('orderRefunded');

    const { rows } = await client.query(
      `select order_status, payment_date is not null as paid from "order" where id = 'o1'`,
    );
    expect(rows).toEqual([{ order_status: 'OrderProcessing', paid: true }]);
  });

  it('還沒開火就標為可取餐時視同開火，寫入開火時間並送出事件', async () => {
    await addOrder('o1', 'OrderPaymentDue', 180);
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');

    await service.applyTransitions('biru', ['o1'], 'OrderPickupAvailable');

    expect(await firedAtOf('o1')).not.toBeNull();
    expect(firedEvents()).toEqual([
      [ORDER_FIRED_EVENT, { orderId: 'o1', organizationId: 'org' }],
    ]);
  });

  it('已開火的訂單標為可取餐時不改開火時間，也不再送開火事件', async () => {
    await addOrder('o1', 'OrderPaymentDue');
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');
    const firedAt = await firedAtOf('o1');
    emit.mockClear();

    await service.applyTransitions('biru', ['o1'], 'OrderPickupAvailable');

    expect(await firedAtOf('o1')).toEqual(firedAt);
    expect(firedEvents()).toEqual([]);
  });

  const payByEcpay = async (id: string) => {
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration)
       values ($1, $1, 'aio') on conflict do nothing`,
      [id],
    );

    return service.recordPaymentResult({
      MerchantTradeNo: id,
      PaymentDate: '2026/12/17 12:00:00',
      RtnCode: '1',
      RtnMsg: 'paid',
      TradeAmt: '100',
      TradeNo: `tn-${id}`,
    });
  };

  it('綠界付款成功、付款時就開火的訂單送出開火事件', async () => {
    await addOrder('o1', 'OrderPaymentDue');

    await expect(payByEcpay('o1')).resolves.toBe('handled');

    expect(firedEvents()).toEqual([
      [ORDER_FIRED_EVENT, { orderId: 'o1', organizationId: 'org' }],
    ]);
  });

  it('異常訂單補付款轉製作中時也送出開火事件', async () => {
    await addOrder('o1', 'OrderProblem');

    await expect(payByEcpay('o1')).resolves.toBe('handled');

    expect(await firedAtOf('o1')).not.toBeNull();
    expect(firedEvents()).toEqual([
      [ORDER_FIRED_EVENT, { orderId: 'o1', organizationId: 'org' }],
    ]);
  });
});
