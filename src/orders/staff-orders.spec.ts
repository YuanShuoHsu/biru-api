import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { platformMidnight } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { LeaderboardsService } from '../leaderboards/leaderboards.service.js';
import { MemberBarcodesService } from '../member-barcodes/member-barcodes.service.js';
import { PointsService } from '../points/points.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import { OrderFiringService } from './order-firing.service.js';
import {
  OrderPricingService,
  type ResolvedOrderItem,
} from './order-pricing.service.js';
import { issueOrderQrSession } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';
import { staffDiscountOf } from './staff-discount.js';

const ORG = 'org';
const SLUG = 'biru';
const QR_SECRET = 'qr-secret';
const HOUR_MS = 60 * 60 * 1000;

describe('員工在自己門市點餐', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let leaderboards: LeaderboardsService;
  let orders: OrdersService;

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    const events = new EventEmitter2();
    const pricing = new OrderPricingService(db);
    const points = new PointsService(
      db,
      {} as never,
      { upgrade: () => Promise.resolve() } as never,
    );
    const prepEstimate = new PrepEstimateService(db);
    orders = new OrdersService(
      db,
      new CouponsService(db, pricing),
      {
        consume: () =>
          Promise.resolve({ lowStock: [], offerStockChanged: false }),
        lockHeldStock: () => Promise.resolve(),
      } as never,
      pricing,
      new OrderQrService(db),
      events,
      {
        refresh: () => Promise.resolve(),
        resetDailyLimits: () => Promise.resolve(0),
      } as never,
      prepEstimate,
      points,
      new OrderFiringService(db, events, prepEstimate),
    );
    leaderboards = new LeaderboardsService(db, {} as never);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('${ORG}', 'Biru', '${SLUG}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7'),
         ('other', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路二段', '24/7');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', '${QR_SECRET}');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}'), ('cookie', '{"zh-TW":"餅乾"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte'), ('cookie', 'menu', 'cookie');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now()), ('cookie-offer', 'cookie', 50, now());
       insert into coupon (id, code, is_public, discount_type, discount_value, discount_currency) values ('ten', 'TEN', true, 'fixed', 10, 'TWD');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('guest', 'Guest', 'Guest', 'guest@example.com', 'zh-TW');`,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate "order", point_transaction, attendance_employee cascade`,
    );
  });

  const employ = async ({
    organizationId = ORG,
    shiftStatus = 'scheduled',
    startsAt = new Date(platformMidnight(Date.now()) + 9 * HOUR_MS),
    terminated = false,
  } = {}) => {
    await client.query(
      `insert into attendance_employee (id, organization_id, user_id, hired_at, terminated_at)
       values ('emp', $1, 'amy', '2026-01-01T00:00:00+08:00', $2)`,
      [organizationId, terminated ? '2026-02-01T00:00:00+08:00' : null],
    );
    await client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, breaks, status)
       values ('shift', $1, 'emp', $2, $3, '[]', $4)`,
      [
        organizationId,
        startsAt.toISOString(),
        new Date(startsAt.getTime() + 4 * HOUR_MS).toISOString(),
        shiftStatus,
      ],
    );
  };

  const items = [
    { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
    { addOns: [], menuItemId: 'cookie', modifiers: {}, quantity: 1 },
  ];

  const quote = (userId: string | null = 'amy') =>
    orders.quote(SLUG, { items, mode: 'counter' }, userId);

  const placeOrder = (
    userId: string | null = 'amy',
    extra: Partial<CreateOrderDto> = {},
    idempotencyKey: string | null = null,
  ) =>
    orders.createOrder(
      SLUG,
      {
        customer: { name: '客人', telephone: '+886912345678' },
        invoice: { type: 'personal' },
        items,
        mode: 'counter',
        payment: 'Cash',
        ...extra,
      } as CreateOrderDto,
      userId,
      'zh-TW',
      idempotencyKey,
      issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value,
    );

  const staffEmployeeIdOf = async (orderId: string) =>
    (
      await client.query<{ id: string | null }>(
        'select staff_employee_id as id from "order" where id = $1',
        [orderId],
      )
    ).rows[0].id;

  it('當天有排班時購物車與訂單都折 85 折，折扣分攤到各品項', async () => {
    await employ();

    expect(await quote()).toMatchObject({
      staffDiscount: '23.00',
      subtotal: '150.00',
      total: '127.00',
    });

    const created = await placeOrder();

    expect(created).toMatchObject({ discount: '23.00', total: '127.00' });
    const { rows } = await client.query<{ discount: string }>(
      'select discount from order_item where order_id = $1 order by unit_price desc',
      [created.id],
    );
    expect(rows).toEqual([{ discount: '15.33' }, { discount: '7.67' }]);
    expect(await staffEmployeeIdOf(created.id)).toBe('emp');
  });

  it.each([
    ['顧客', 'guest', {}],
    ['未登入', null, {}],
    ['排班已取消', 'amy', { shiftStatus: 'cancelled' }],
    ['已離職', 'amy', { terminated: true }],
    ['別間門市的員工', 'amy', { organizationId: 'other' }],
    [
      '隔天才有排班',
      'amy',
      { startsAt: new Date(platformMidnight(Date.now()) + 33 * HOUR_MS) },
    ],
  ])('%s照原價，不算員工訂單', async (_, userId, employment) => {
    await employ(employment);

    expect(await quote(userId)).toMatchObject({
      staffDiscount: null,
      total: '150.00',
    });

    const created = await placeOrder(userId);

    expect(created.total).toBe('150.00');
    expect(await staffEmployeeIdOf(created.id)).toBeNull();
  });

  it('用預購券的份不折，沒有其他要付的錢就不算員工訂單', async () => {
    await employ();
    const covered = {
      orderQuantity: 1,
      prepaidUnitPrice: '100.00',
      unitPrice: '20.00',
    };
    const paid = {
      orderQuantity: 1,
      prepaidUnitPrice: null,
      unitPrice: '50.00',
    };

    const itemsOf = (...lines: object[]) => lines as ResolvedOrderItem[];

    await expect(
      staffDiscountOf(db, ORG, 'amy', itemsOf(covered, paid)),
    ).resolves.toMatchObject({
      discount: 8,
      employeeId: 'emp',
      itemDiscounts: [0, 8],
    });
    await expect(
      staffDiscountOf(db, ORG, 'amy', itemsOf(covered)),
    ).resolves.toBeNull();
  });

  it('使用優惠碼時只折優惠碼，算一般訂單', async () => {
    await employ();

    const created = await placeOrder('amy', { discountCode: 'TEN' });

    expect(created).toMatchObject({ discount: '10.00', total: '140.00' });
    expect(await staffEmployeeIdOf(created.id)).toBeNull();
  });

  it('照試算的金額下單，金額和客人看到的不同就不成立', async () => {
    await employ();
    const { total: expectedTotal } = await quote();
    const orderCount = async () =>
      (await client.query('select 1 from "order"')).rows.length;

    await expect(
      placeOrder('amy', { expectedTotal: '150.00' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'orderTotalChanged' },
    });
    expect(await orderCount()).toBe(0);

    await expect(placeOrder('amy', { expectedTotal })).resolves.toMatchObject({
      total: '127.00',
    });
    await expect(
      placeOrder('amy', { discountCode: 'TEN', expectedTotal: '140' }),
    ).resolves.toMatchObject({ total: '140.00' });
  });

  it('成立後用同一把 key 重送時，金額變了也回同一張訂單', async () => {
    const created = await placeOrder('guest', { expectedTotal: '150' }, 'key');
    await client.exec(`update offer set price = 60 where id = 'cookie-offer'`);
    onTestFinished(async () => {
      await client.exec(
        `update offer set price = 50 where id = 'cookie-offer'`,
      );
    });

    await expect(
      placeOrder('guest', { expectedTotal: '160' }, 'key'),
    ).resolves.toMatchObject({ id: created.id, total: '150.00' });
    await expect(
      placeOrder('guest', { expectedTotal: '150' }, 'next'),
    ).rejects.toMatchObject({ response: { code: 'orderTotalChanged' } });
    await expect(
      placeOrder('guest', { expectedTotal: '160' }, 'next'),
    ).resolves.toMatchObject({ total: '160.00' });
  });

  it('付款後不累積點數，也不進排行榜', async () => {
    await employ();

    await expect(
      orders.estimatePoints(SLUG, { items, mode: 'counter' }, 'amy'),
    ).resolves.toEqual({ expectedPoints: 0 });

    const staffOrder = await placeOrder();
    const guestOrder = await placeOrder('guest');
    await orders.applyTransitions(
      SLUG,
      [staffOrder.id, guestOrder.id],
      'OrderProcessing',
    );

    expect(
      (
        await client.query<{ orderId: string }>(
          `select order_id as "orderId" from point_transaction where type = 'earn'`,
        )
      ).rows,
    ).toEqual([{ orderId: guestOrder.id }]);
    expect(
      (await leaderboards.customerRanking(ORG, 'all')).map(
        ({ userId }) => userId,
      ),
    ).toEqual(['guest']);
  });

  it('新客優惠折得比員工折扣少時不預設選', async () => {
    await employ();
    await client.exec(
      `insert into coupon (id, code, is_public, new_customer_only, discount_type, discount_value, discount_currency) values ('hello', 'HELLO', true, true, 'fixed', 20, 'TWD')`,
    );
    onTestFinished(async () => {
      await client.exec(`delete from coupon where id = 'hello'`);
    });
    const coupons = new CouponsService(db, new OrderPricingService(db));
    const suggest = () =>
      coupons.suggestNewCustomerOffer(SLUG, { items, mode: 'pickup' }, 'amy');

    await expect(suggest()).resolves.toEqual({ code: null });

    // 平板掃條碼下單沒有員工折扣
    const tablet: PairedTablet = {
      id: 'tablet',
      name: '點餐平板',
      purpose: 'order',
      organizationId: ORG,
      organizationSlug: SLUG,
      organizationName: 'Biru',
      dineInTableCount: null,
    };
    await client.exec(
      `insert into tablet_device (id, organization_id, name, purpose) values ('tablet', '${ORG}', '點餐平板', 'order')`,
    );
    const barcodes = new MemberBarcodesService(db, new EventEmitter2());
    const { token } = await barcodes.issue('amy');
    const cart = { items, mode: 'pickup' as const };
    const { id: memberGrantId } = await barcodes.redeem(tablet, {
      ...cart,
      token,
    });
    await expect(
      coupons.suggestNewCustomerOffer(
        SLUG,
        { ...cart, memberGrantId },
        null,
        tablet,
      ),
    ).resolves.toEqual({ code: 'HELLO' });

    await client.exec(
      `update coupon set discount_value = 30 where id = 'hello'`,
    );
    await expect(suggest()).resolves.toEqual({ code: 'HELLO' });
  });
});
