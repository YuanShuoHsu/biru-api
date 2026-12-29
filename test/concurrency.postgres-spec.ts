import { EventEmitter2 } from '@nestjs/event-emitter';

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type QueryResultRow } from 'pg';
import { inject } from 'vitest';

import { CouponsService } from '../src/coupons/coupons.service.js';
import * as schema from '../src/db/schema/index.js';
import type { DrizzleDB } from '../src/drizzle/drizzle.module.js';
import { EcpayOrderRefundService } from '../src/ecpay/services/ecpay-order-refund.service.js';
import { IngredientPriceHistoryService } from '../src/inventory/ingredient-price-history.service.js';
import { InventoryTransactionsService } from '../src/inventory/inventory-transactions.service.js';
import { MenuStockService } from '../src/inventory/menu-stock.service.js';
import { MemberTiersService } from '../src/member-tiers/member-tiers.service.js';
import type { CreateOrderDto } from '../src/orders/dto/create-order.dto.js';
import { OrderFiringService } from '../src/orders/order-firing.service.js';
import { OrderPricingService } from '../src/orders/order-pricing.service.js';
import { issueOrderQrSession } from '../src/orders/order-qr-token.js';
import { OrderQrService } from '../src/orders/order-qr.service.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { PrepEstimateService } from '../src/orders/prep-estimate.service.js';
import { PointsService } from '../src/points/points.service.js';
import { PrepaidTicketRedemptionService } from '../src/prepaid-plans/prepaid-ticket-redemption.service.js';
import { ReservationsService } from '../src/reservations/reservations.service.js';
import { issueWaitlistQrSession } from '../src/waitlist/waitlist-qr-token.js';
import { WaitlistService } from '../src/waitlist/waitlist.service.js';

import { testInvoiceMerchants } from './ecpay-merchants.js';

const ORG = 'org';
const SLUG = 'biru';
const QR_SECRET = 'qr-secret';
const CONCURRENCY = 10;

const times = <T>(count: number, run: (index: number) => Promise<T>) =>
  Promise.allSettled(Array.from({ length: count }, (_, index) => run(index)));

const fulfilled = <T>(results: PromiseSettledResult<T>[]) =>
  results.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  );

const rejectedCodes = (results: PromiseSettledResult<unknown>[]) =>
  results.flatMap((result) =>
    result.status === 'rejected'
      ? [
          (result.reason as { response?: { code: string } }).response?.code ??
            String(result.reason),
        ]
      : [],
  );

const repeat = <T>(value: T, count: number) => Array<T>(count).fill(value);

// PGlite 只有一條連線，交易會排隊執行，測不出缺少鎖定的問題
describe('同時操作（PostgreSQL）', () => {
  let pool: Pool;
  let coupons: CouponsService;
  let orders: OrdersService;
  let points: PointsService;
  let redemptions: PrepaidTicketRedemptionService;
  let refunds: EcpayOrderRefundService;
  let reservations: ReservationsService;
  let waitlist: WaitlistService;
  const redeemAtEcpay = vi.fn();

  const rows = async <T extends QueryResultRow>(query: string) =>
    (await pool.query<T>(query)).rows;

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    pool = new Pool({
      connectionString: inject('postgresUrl'),
      max: CONCURRENCY * 2,
    });
    // 先建好連線，否則前幾個請求會因為連線時間而錯開
    await Promise.all(
      Array.from({ length: CONCURRENCY * 2 }, () =>
        pool.query('select pg_sleep(0.05)'),
      ),
    );
    const db: DrizzleDB = drizzle({ client: pool, schema });
    const events = new EventEmitter2();
    const inventory = new InventoryTransactionsService(
      db,
      events,
      new IngredientPriceHistoryService(db),
    );
    const menuStock = new MenuStockService(db, events);
    const pricing = new OrderPricingService(db);
    const prepEstimate = new PrepEstimateService(db);
    const orderQr = new OrderQrService(db);
    coupons = new CouponsService(db, pricing);
    points = new PointsService(db, {} as never, new MemberTiersService(db));
    orders = new OrdersService(
      db,
      coupons,
      inventory,
      pricing,
      orderQr,
      events,
      menuStock,
      prepEstimate,
      points,
      new OrderFiringService(db, events, prepEstimate),
    );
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
    );
    redemptions = new PrepaidTicketRedemptionService(db, {
      redeem: redeemAtEcpay,
    } as never);
    reservations = new ReservationsService(db, events, {} as never);
    waitlist = new WaitlistService(db, events, orderQr);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await pool.end();
  });

  beforeEach(async () => {
    redeemAtEcpay.mockReset();
    await pool.query(
      `truncate organization, "user", coupon, prepaid_plan, menu, catalog_item, customer_serial cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values ('${ORG}', 'Biru', '${SLUG}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
       insert into organization_operating_type (organization_id, operating_type) values ('${ORG}', 'direct');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', '${QR_SECRET}');
       insert into dining_table (id, organization_id, table_number, min_party_size, max_party_size) values ('t1', '${ORG}', 1, 1, 4), ('t2', '${ORG}', 2, 1, 4);
       insert into "user" (id, name, first_name, email) select 'u' || n, 'u' || n, 'u' || n, 'u' || n || '@example.com' from generate_series(0, ${CONCURRENCY - 1}) n;
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
       insert into ingredient (id, organization_id, name, unit_code, inventory_level) values ('beans', '${ORG}', '{"zh-TW":"咖啡豆"}', 'GRM', 1000);
       insert into recipe (id, organization_id, menu_item_id, name) values ('latte-recipe', '${ORG}', 'latte', '{"zh-TW":"拿鐵"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('latte-beans', 'latte-recipe', 'beans', 18);`,
    );
  });

  const placeOrder = ({
    discountCode,
    idempotencyKey = null,
    userId = null,
  }: {
    discountCode?: string;
    idempotencyKey?: string | null;
    userId?: string | null;
  } = {}) =>
    orders.createOrder(
      SLUG,
      {
        customer: { name: '客人', telephone: '+886912345678' },
        discountCode,
        invoice: { type: 'personal' },
        items: [
          { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
        ],
        mode: 'counter',
        payment: 'Cash',
      } as CreateOrderDto,
      userId,
      'zh-TW',
      idempotencyKey,
      issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value,
    );

  const beans = async () =>
    Number(
      (
        await rows<{ level: string }>(
          'select inventory_level as level from ingredient',
        )
      )[0].level,
    );

  it('只剩 3 份時同時下 10 張單，剛好賣出 3 份，單號不重複', async () => {
    await pool.query(
      `update offer set inventory_level = '{"value":3}' where id = 'latte-offer'`,
    );

    const results = await times(CONCURRENCY, () => placeOrder());

    expect(rejectedCodes(results)).toEqual(
      repeat('menuItemInsufficientStock', CONCURRENCY - 3),
    );
    const placed = await rows<{ order_number: string }>(
      'select order_number from "order"',
    );
    expect(placed).toHaveLength(3);
    expect(new Set(placed.map(({ order_number }) => order_number)).size).toBe(
      3,
    );
    expect(await beans()).toBe(1000 - 18 * 3);
  });

  it('同一次結帳重複送出只成立一張訂單，也只扣一次食材', async () => {
    const results = await times(CONCURRENCY, () =>
      placeOrder({ idempotencyKey: 'checkout' }),
    );

    expect(rejectedCodes(results)).toEqual([]);
    expect(new Set(fulfilled(results).map(({ id }) => id)).size).toBe(1);
    expect(await beans()).toBe(1000 - 18);
  });

  it('同一張訂單同時取消多次，食材只加回一次', async () => {
    const { id } = await placeOrder();

    await times<unknown>(CONCURRENCY, (index) =>
      index % 2
        ? orders.cancelOrders([id])
        : orders.applyTransitions(SLUG, [id], 'OrderCancelled'),
    );

    expect(await beans()).toBe(1000);
  });

  it('同一張訂單同時全額退款多次，只退一次款', async () => {
    const { id } = await placeOrder({ userId: 'u0' });
    await orders.applyTransitions(SLUG, [id], 'OrderProcessing');

    const results = await times(CONCURRENCY, () =>
      refunds.refundOrder(SLUG, id, { reasonCode: 'wrongItem' }),
    );

    expect(fulfilled(results)).toHaveLength(1);
    expect(await rows('select amount from refund')).toEqual([
      { amount: '100.00' },
    ]);
    expect(await beans()).toBe(1000);
    expect((await points.getAllMine('u0')).balance).toBe(0);
  });

  it('限量 3 張的優惠券同時領取，只發出 3 張', async () => {
    await pool.query(
      `insert into coupon (id, code, discount_type, discount_value, is_claimable, total_limit) values ('limited', 'LIMITED', 'fixed', 10, true, 3)`,
    );

    const results = await times(CONCURRENCY, (index) =>
      coupons.claim('limited', `u${index}`),
    );

    expect(rejectedCodes(results)).toEqual(repeat('usedUp', CONCURRENCY - 3));
    expect(await rows('select id from user_coupon')).toHaveLength(3);
  });

  it('同一人用同一組每人限用一次的代碼同時下單，只有一張套用成功', async () => {
    await pool.query(
      `insert into coupon (id, code, discount_type, discount_value, per_user_limit) values ('once', 'ONCE', 'fixed', 10, 1)`,
    );

    const results = await times(CONCURRENCY, () =>
      placeOrder({ discountCode: 'ONCE', userId: 'u0' }),
    );

    expect(fulfilled(results)).toHaveLength(1);
    expect(new Set(rejectedCodes(results))).toEqual(
      new Set(['perUserLimitReached']),
    );
    expect(await rows('select used_count from coupon')).toEqual([
      { used_count: 1 },
    ]);
    expect(await beans()).toBe(1000 - 18);
  });

  it('點數只夠換 2 張時同時兌換，不會扣成負的', async () => {
    await pool.query(
      `insert into coupon (id, code, discount_type, discount_value, points_cost) values ('reward', 'REWARD', 'fixed', 10, 15);
       insert into point_transaction (id, user_id, organization_id, type, points, remaining_points) values ('earned', 'u0', '${ORG}', 'earn', 40, 40);`,
    );

    const results = await times(CONCURRENCY, () =>
      points.redeem('u0', 'reward'),
    );

    expect(rejectedCodes(results)).toEqual(
      repeat('insufficient', CONCURRENCY - 2),
    );
    expect((await points.getAllMine('u0')).balance).toBe(10);
    expect(await rows('select id from user_coupon')).toHaveLength(2);
  });

  it('多位會員同時第一次完成訂單，顧客序號連續且不重複', async () => {
    const placed = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, index) =>
        placeOrder({ userId: `u${index}` }),
      ),
    );
    const ids = placed.map(({ id }) => id);
    await orders.applyTransitions(SLUG, ids, 'OrderProcessing');
    await orders.applyTransitions(SLUG, ids, 'OrderPickupAvailable');

    const results = await times(CONCURRENCY, (index) =>
      orders.applyTransitions(SLUG, [ids[index]], 'OrderDelivered'),
    );

    expect(rejectedCodes(results)).toEqual([]);
    const serials = await rows<{ serial: number }>(
      'select serial from customer_serial where organization_id is null order by serial',
    );
    expect(serials.map(({ serial }) => Number(serial))).toEqual(
      Array.from({ length: CONCURRENCY }, (_, index) => index + 1),
    );
  });

  it('同時訂同一個時段，不會把同一桌訂給兩組人', async () => {
    const tomorrow = new Date(Date.now() + 32 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const results = await times(CONCURRENCY, (index) =>
      reservations.create(
        SLUG,
        `u${index}`,
        {
          name: '王小明',
          partySize: 2,
          phoneNumber: '+886912345678',
          startAt: new Date(`${tomorrow}T12:00:00+08:00`).toISOString(),
        },
        null,
      ),
    );

    // 線上只開放一半座位，兩張四人桌只能訂走一張
    expect(fulfilled(results)).toHaveLength(1);
    expect(await rows('select id from reservation')).toHaveLength(1);
    expect(await rows('select id from reservation_table')).toHaveLength(1);
  });

  it('同時抽候位號碼牌，號碼連續且不重複', async () => {
    const session = issueWaitlistQrSession(ORG, QR_SECRET).value;

    const results = await times(CONCURRENCY, (index) =>
      waitlist.createTicket(
        SLUG,
        { name: '王小明', partySize: 2, phoneNumber: `+88691234567${index}` },
        null,
        'zh-TW',
        null,
        session,
      ),
    );

    expect(rejectedCodes(results)).toEqual([]);
    const tickets = await rows<{ number: number }>(
      'select number from waitlist_ticket order by number',
    );
    expect(tickets.map(({ number }) => number)).toEqual(
      Array.from({ length: CONCURRENCY }, (_, index) => index + 1),
    );
  });

  it('同一張預購券同時核銷多次，只對綠界送出一次', async () => {
    const { id } = await placeOrder({ userId: 'u0' });
    await pool.query(
      `insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, gift_quantity, unit_price) values ('plan', '{"zh-TW":"方案"}', 'latte', 5, 1, 100);
       insert into "order" (id, seller_id, customer, mode, order_number, order_status, payment_method, payment_date, subtotal, user_id, prepaid_plan_id) values ('purchase', '${ORG}', '{"name":"客人"}', 'counter', 'P1', 'OrderDelivered', 'Credit', now(), 500, 'u0', 'plan');
       insert into prepaid_purchase (order_id, gift_quantity, issued_at) values ('purchase', 1, now());
       insert into prepaid_ticket (id, order_id, type, ticket_no, write_off_no, redemption_item_id) select 'ticket', 'purchase', 'paid', 'T1', 'W1', id from order_item where order_id = '${id}';
       update "order" set order_status = 'OrderPickupAvailable', payment_date = now() where id = '${id}';`,
    );

    await times(CONCURRENCY, () => redemptions.settle(id));

    expect(redeemAtEcpay).toHaveBeenCalledExactlyOnceWith('W1');
    expect(await rows('select status from prepaid_ticket')).toEqual([
      { status: 'redeemed' },
    ]);
  });
});
