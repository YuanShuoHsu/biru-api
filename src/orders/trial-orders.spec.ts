import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { platformDateString } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { findNewCustomerRefusal } from '../coupons/new-customers.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { LeaderboardsService } from '../leaderboards/leaderboards.service.js';
import { PointsService } from '../points/points.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import { OrderFiringService } from './order-firing.service.js';
import { OrderPricingService } from './order-pricing.service.js';
import { issueOrderQrSession } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';

const ORG = 'org';
const SLUG = 'biru';
const QR_SECRET = 'qr-secret';

const TABLET: PairedTablet = {
  id: 'tablet',
  name: '點餐平板',
  organizationId: ORG,
  purpose: 'order',
} as PairedTablet;

describe('開幕前試點餐', () => {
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
      new PointsService(
        db,
        {} as never,
        { upgrade: () => Promise.resolve() } as never,
      ),
      new OrderFiringService(db, events, prepEstimate),
    );
    leaderboards = new LeaderboardsService(db, {} as never);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('${ORG}', 'Biru', '${SLUG}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7'),
         ('other', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路二段', '24/7');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', '${QR_SECRET}');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
       insert into tablet_device (id, organization_id, name, purpose) values ('tablet', '${ORG}', '點餐平板', 'order');
       insert into "user" (id, name, first_name, email, lang, role) values
         ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW', 'user'),
         ('neighbor', 'Neighbor', 'Neighbor', 'neighbor@example.com', 'zh-TW', 'user'),
         ('platform', 'Platform', 'Platform', 'platform@example.com', 'zh-TW', 'admin'),
         ('guest', 'Guest', 'Guest', 'guest@example.com', 'zh-TW', 'user');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m1', '${ORG}', 'staff', 'member', now()),
         ('m2', 'other', 'neighbor', 'owner', now());`,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate "order", point_transaction, customer_serial, customer_milestone cascade`,
    );
    await setOpening(true);
  });

  const setOpening = (comingSoon: boolean) =>
    client.query(
      'update organization set coming_soon = $1, closed_at = null where id = $2',
      [comingSoon, ORG],
    );

  const items = [
    { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
  ];

  const placeOrder = (
    userId: string | null,
    tablet: PairedTablet | null = null,
  ) =>
    orders.createOrder(
      SLUG,
      {
        customer: { name: '客人', telephone: '+886912345678' },
        invoice: { type: 'personal' },
        items,
        mode: 'counter',
        payment: 'Cash',
      } as unknown as CreateOrderDto,
      userId,
      'zh-TW',
      null,
      issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value,
      undefined,
      tablet,
    );

  it.each([
    ['店員', 'staff', null],
    ['平台管理員', 'platform', null],
    ['店內平板', null, TABLET],
  ])('%s可以下單，並標成試點餐', async (_, userId, tablet) => {
    await expect(orders.findTrialAccess(SLUG, userId, tablet)).resolves.toEqual(
      { allowed: true },
    );
    await expect(placeOrder(userId, tablet)).resolves.toMatchObject({
      isTrial: true,
      total: '100.00',
    });
  });

  it.each([
    ['未登入', null],
    ['顧客', 'guest'],
    ['別間門市的員工', 'neighbor'],
  ])('%s仍不能下單', async (_, userId) => {
    await expect(orders.findTrialAccess(SLUG, userId, null)).resolves.toEqual({
      allowed: false,
    });
    await expect(placeOrder(userId)).rejects.toMatchObject({
      response: { code: 'organizationComingSoon' },
      status: 409,
    });
  });

  it('別間門市或候位用的平板不能試點餐', async () => {
    for (const tablet of [
      { ...TABLET, organizationId: 'other' },
      { ...TABLET, purpose: 'waitlist' as const },
    ])
      await expect(orders.findTrialAccess(SLUG, null, tablet)).resolves.toEqual(
        { allowed: false },
      );
  });

  it('停業的門市不能試點餐', async () => {
    await client.query(
      'update organization set closed_at = now() where id = $1',
      [ORG],
    );

    await expect(placeOrder('staff')).rejects.toMatchObject({
      response: { code: 'organizationClosed' },
    });
  });

  it('開幕後店員的訂單是一般訂單', async () => {
    await setOpening(false);

    await expect(orders.findTrialAccess(SLUG, 'staff', null)).resolves.toEqual({
      allowed: false,
    });
    await expect(placeOrder('staff')).resolves.toMatchObject({
      isTrial: false,
    });
  });

  describe('營業時間外', () => {
    beforeEach(async () => {
      await setOpening(false);
      const today = platformDateString(new Date());
      await client.query(
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through) values ('closed', $1, $2, $2)`,
        [ORG, today],
      );
    });

    afterEach(() => client.exec('delete from organization_special_hours'));

    it.each([
      ['未登入', null],
      ['顧客', 'guest'],
      ['別間門市的員工', 'neighbor'],
    ])('%s不能用店內 QR code 下單', async (_, userId) => {
      await expect(placeOrder(userId)).rejects.toMatchObject({
        response: { code: 'outsideOpeningHours' },
        status: 400,
      });
    });

    it.each([
      ['店員', 'staff', null],
      ['店內平板', null, TABLET],
    ])('%s仍可下單，算一般訂單', async (_, userId, tablet) => {
      await expect(placeOrder(userId, tablet)).resolves.toMatchObject({
        isTrial: false,
      });
    });
  });

  it('付款取餐後不算會員消費，開幕後第一位顧客仍是第 1 號', async () => {
    await expect(
      orders.estimatePoints(SLUG, { items, mode: 'counter' }, 'staff'),
    ).resolves.toEqual({ expectedPoints: 0 });

    const trial = await placeOrder('staff');
    expect(trial.expectedPoints).toBeNull();
    await setOpening(false);
    const first = await placeOrder('guest');
    for (const status of [
      'OrderProcessing',
      'OrderPickupAvailable',
      'OrderDelivered',
    ] as const)
      await orders.applyTransitions(SLUG, [trial.id, first.id], status);

    const { rows: earned } = await client.query(
      `select order_id as "orderId" from point_transaction where type = 'earn'`,
    );
    expect(earned).toEqual([{ orderId: first.id }]);
    const { rows: serials } = await client.query(
      `select serial, user_id as "userId" from customer_serial where organization_id = '${ORG}'`,
    );
    expect(serials).toEqual([{ serial: 1, userId: 'guest' }]);
    expect(
      (await leaderboards.customerRanking(ORG, 'all')).map(
        ({ userId }) => userId,
      ),
    ).toEqual(['guest']);
    await expect(findNewCustomerRefusal(db, 'staff')).resolves.toBeNull();
    await expect(findNewCustomerRefusal(db, 'guest')).resolves.toBe(
      'firstPurchaseCompleted',
    );
  });
});
