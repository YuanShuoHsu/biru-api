import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { pointTransaction } from '../db/schema/points.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import { PointsService } from '../points/points.service.js';

import { OrderFiringService } from './order-firing.service.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService 轉換時的點數與顧客序號', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let points: PointsService;
  let service: OrdersService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    points = new PointsService(
      db as unknown as DrizzleDB,
      {} as MailsService,
      new MemberTiersService(db as unknown as DrizzleDB),
    );
    service = new OrdersService(
      db as unknown as DrizzleDB,
      { revokeUnearnedSpendCoupons: vi.fn() } as never,
      {
        lockHeldStock: vi.fn(),
        restoreAll: vi.fn().mockResolvedValue(false),
      } as never,
      {} as never,
      {} as never,
      new EventEmitter2(),
      { refresh: vi.fn() } as never,
      {} as never,
      points,
      new OrderFiringService(
        db as unknown as DrizzleDB,
        new EventEmitter2(),
        {} as never,
      ),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name) values ('amy', 'amy', 'amy@example.com', 'amy');
       insert into coupon (id, code, discount_type, discount_value, points_cost) values ('c1', 'LATTE', 'fixed', 10, 15);`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate point_transaction, user_coupon, order_item, "order", customer_serial cascade',
    );
  });

  const addUnpaidOrder = async (id: string, userId: string | null) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, user_id, created_at)
       values ($1, '{"name":"客人"}', 'counter', $1, 'OrderPaymentDue', 'Cash', $1, 'org', 1000, $2, now())`,
      [id, userId],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
       values ($1, $1, 'm1', '拿鐵', 1, 1000)`,
      [id],
    );
  };

  const orderPoints = () =>
    db
      .select({
        points: pointTransaction.points,
        remainingPoints: pointTransaction.remainingPoints,
        type: pointTransaction.type,
      })
      .from(pointTransaction)
      .where(isNotNull(pointTransaction.orderId))
      .orderBy(pointTransaction.type);

  it('現金訂單入點且部分用掉後退回待付款，取消當下就收回點數，不必等補漏', async () => {
    await addUnpaidOrder('o1', 'amy');
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');
    await points.redeem('amy', 'c1');

    await service.applyTransitions('biru', ['o1'], 'OrderPaymentDue');
    expect(await orderPoints()).toEqual([
      { points: 20, remainingPoints: 5, type: 'earn' },
    ]);

    await service.applyTransitions('biru', ['o1'], 'OrderCancelled');

    expect(await orderPoints()).toEqual([
      { points: 20, remainingPoints: 0, type: 'earn' },
      { points: -20, remainingPoints: -15, type: 'revoke' },
    ]);
    expect((await points.getAllMine('amy')).balance).toBe(-15);
  });

  it('取餐完成才發顧客序號並標示里程碑，退回未付款時收回', async () => {
    const holders = async () =>
      (
        await client.query<{ user_id: string | null }>(
          'select user_id from customer_serial where organization_id is null',
        )
      ).rows.map(({ user_id }) => user_id);
    await addUnpaidOrder('o1', 'amy');
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');
    await service.applyTransitions('biru', ['o1'], 'OrderPickupAvailable');
    await expect(holders()).resolves.toEqual([]);

    const milestones = [
      { scope: 'brand', serial: 1 },
      { scope: 'store', serial: 1 },
    ];
    await expect(
      service.applyTransitions('biru', ['o1'], 'OrderDelivered'),
    ).resolves.toMatchObject([{ customerMilestones: milestones }]);
    await expect(holders()).resolves.toEqual(['amy']);
    await expect(service.listOrders('biru')).resolves.toMatchObject({
      data: [{ customerMilestones: milestones }],
    });

    await service.applyTransitions('biru', ['o1'], 'OrderPickupAvailable');
    await service.applyTransitions('biru', ['o1'], 'OrderProcessing');
    await expect(holders()).resolves.toEqual(['amy']);

    await service.applyTransitions('biru', ['o1'], 'OrderPaymentDue');
    await expect(holders()).resolves.toEqual([null]);
  });

  it('沒有入點的未付款訂單逾時取消時不收回，也不產生任何點數明細', async () => {
    await addUnpaidOrder('o1', 'amy');
    await addUnpaidOrder('o2', null);
    const revokeForOrder = vi.spyOn(points, 'revokeForOrder');
    onTestFinished(() => revokeForOrder.mockRestore());

    await service.cancelOrders(['o1', 'o2']);

    expect(revokeForOrder).not.toHaveBeenCalled();
    expect(await db.select().from(pointTransaction)).toEqual([]);
  });
});
