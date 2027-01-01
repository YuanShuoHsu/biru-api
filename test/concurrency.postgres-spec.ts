import { EventEmitter2 } from '@nestjs/event-emitter';

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type QueryResultRow } from 'pg';
import { inject } from 'vitest';

import { CouponsService } from '../src/coupons/coupons.service.js';
import * as schema from '../src/db/schema/index.js';
import type { DrizzleDB } from '../src/drizzle/drizzle.module.js';
import { EcpayOrderCancellationService } from '../src/ecpay/services/ecpay-order-cancellation.service.js';
import { EcpayOrderRefundService } from '../src/ecpay/services/ecpay-order-refund.service.js';
import { SelfRefundAlertService } from '../src/ecpay/services/self-refund-alert.service.js';
import { EmailCampaignSenderService } from '../src/email-campaigns/email-campaign-sender.service.js';
import { EmailCampaignsService } from '../src/email-campaigns/email-campaigns.service.js';
import { IngredientPriceHistoryService } from '../src/inventory/ingredient-price-history.service.js';
import { InventoryTransactionsService } from '../src/inventory/inventory-transactions.service.js';
import { InventoryTransfersService } from '../src/inventory/inventory-transfers.service.js';
import { MenuStockService } from '../src/inventory/menu-stock.service.js';
import { SupplierBillsService } from '../src/inventory/supplier-bills.service.js';
import { MemberTiersService } from '../src/member-tiers/member-tiers.service.js';
import { OrderLabelsService } from '../src/order-labels/order-labels.service.js';
import type { CreateOrderDto } from '../src/orders/dto/create-order.dto.js';
import { OrderFiringService } from '../src/orders/order-firing.service.js';
import { OrderPricingService } from '../src/orders/order-pricing.service.js';
import { issueOrderQrSession } from '../src/orders/order-qr-token.js';
import { OrderQrService } from '../src/orders/order-qr.service.js';
import { orderAccessToken } from '../src/orders/order-access-token.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { PrepEstimateService } from '../src/orders/prep-estimate.service.js';
import { PartnerCodesService } from '../src/partners/partner-codes.service.js';
import { PartnerCommissionPlansService } from '../src/partners/partner-commission-plans.service.js';
import { PartnerSettlementsService } from '../src/partners/partner-settlements.service.js';
import { PartnersService } from '../src/partners/partners.service.js';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service.js';
import { PointsService } from '../src/points/points.service.js';
import { PrepaidTicketRedemptionService } from '../src/prepaid-plans/prepaid-ticket-redemption.service.js';
import { ReservationsService } from '../src/reservations/reservations.service.js';
import { ServiceCallsService } from '../src/service-calls/service-calls.service.js';
import { SharedCartsService } from '../src/shared-carts/shared-carts.service.js';
import { issueWaitlistQrSession } from '../src/waitlist/waitlist-qr-token.js';
import { WaitlistService } from '../src/waitlist/waitlist.service.js';

import {
  createPaymentMerchants,
  testInvoiceMerchants,
} from './ecpay-merchants.js';

const ORG = 'org';
const SLUG = 'biru';
const QR_SECRET = 'qr-secret';
const HOUR_MS = 60 * 60 * 1000;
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
  let cancellations: EcpayOrderCancellationService;
  let campaigns: EmailCampaignsService;
  let campaignSender: EmailCampaignSenderService;
  let coupons: CouponsService;
  let inventory: InventoryTransactionsService;
  let labels: OrderLabelsService;
  let orders: OrdersService;
  let partnerCodes: PartnerCodesService;
  let partnerPlans: PartnerCommissionPlansService;
  let partners: PartnersService;
  let points: PointsService;
  let redemptions: PrepaidTicketRedemptionService;
  let refunds: EcpayOrderRefundService;
  let reservations: ReservationsService;
  let serviceCalls: ServiceCallsService;
  let settlements: PartnerSettlementsService;
  let sharedCarts: SharedCartsService;
  let supplierBills: SupplierBillsService;
  let transfers: InventoryTransfersService;
  let waitlist: WaitlistService;
  const refundAtEcpay = vi.fn();
  const redeemAtEcpay = vi.fn();
  const sendEmailCampaign = vi.fn();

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
    inventory = new InventoryTransactionsService(
      db,
      events,
      new IngredientPriceHistoryService(db),
    );
    transfers = new InventoryTransfersService(db, events, inventory);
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
      { execute: refundAtEcpay } as never,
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
      createPaymentMerchants(db),
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );
    cancellations = new EcpayOrderCancellationService(
      db,
      refunds,
      {} as never,
      orders,
      new SelfRefundAlertService(db, {} as never),
    );
    redemptions = new PrepaidTicketRedemptionService(db, {
      redeem: redeemAtEcpay,
    } as never);
    reservations = new ReservationsService(db, events, {} as never);
    waitlist = new WaitlistService(db, events, orderQr);
    serviceCalls = new ServiceCallsService(db, events);
    sharedCarts = new SharedCartsService(db, orderQr, pricing, events, {
      publicMemberImage: (image: string | null) => image,
    } as never);
    supplierBills = new SupplierBillsService(db);
    labels = new OrderLabelsService(db, { t: (key: string) => key } as never);
    partners = new PartnersService(db, coupons);
    partnerCodes = new PartnerCodesService(db, coupons);
    partnerPlans = new PartnerCommissionPlansService(db);
    settlements = new PartnerSettlementsService(
      db,
      {} as never,
      new PayrollRulesService(db),
    );
    const config = { get: () => '100' } as never;
    const mails = { sendEmailCampaign } as never;
    campaigns = new EmailCampaignsService(db, config, mails);
    campaignSender = new EmailCampaignSenderService(db, config, mails);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await pool.end();
  });

  beforeEach(async () => {
    refundAtEcpay.mockReset().mockResolvedValue({ RtnCode: '1' });
    redeemAtEcpay.mockReset();
    sendEmailCampaign.mockReset().mockResolvedValue(true);
    await pool.query(
      `truncate organization, "user", coupon, prepaid_plan, menu, catalog_item, customer_serial, partner, partner_commission_plan, email_campaign cascade;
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
    pickup = false,
    userId = null,
  }: {
    discountCode?: string;
    idempotencyKey?: string | null;
    pickup?: boolean;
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
        ...(pickup
          ? {
              mode: 'pickup',
              payment: 'Credit',
              pickupTime: new Date(
                Math.ceil(Date.now() / HOUR_MS) * HOUR_MS + 6 * HOUR_MS,
              ).toISOString(),
            }
          : { mode: 'counter', payment: 'Cash' }),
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

  it('同一人同時取消多張已付款的自取訂單，只有 3 張成功', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1)
      ids.push((await placeOrder({ pickup: true, userId: 'u0' })).id);
    await pool.query(
      `update "order" set order_status = 'OrderProcessing', payment_date = now(), merchant_trade_no = id, trade_no = id, fire_at = (now() at time zone 'utc') + interval '30 hours';
       update invoice set status = 'voided';`,
    );

    const results = await Promise.allSettled(
      ids.map((id) =>
        cancellations.cancel(
          SLUG,
          id,
          { hasTwoFactorSession: true, id: 'u0', role: 'user' },
          null,
        ),
      ),
    );

    expect(rejectedCodes(results)).toEqual(repeat('selfCancelLimitReached', 3));
    expect(refundAtEcpay).toHaveBeenCalledTimes(3);
    expect(await rows(`select count(*)::int as refunds from refund`)).toEqual([
      { refunds: 3 },
    ]);
  });

  it('共享點餐的逾時訂單付款到帳時同時重新下單，只成立一張', async () => {
    const qrSession = issueOrderQrSession(
      ORG,
      QR_SECRET,
      'counter',
      null,
    ).value;

    const results = await times(CONCURRENCY, async (index) => {
      const { issued } = await sharedCarts.create(
        SLUG,
        { avatar: 'cat', mode: 'counter', nickname: '小明' },
        null,
        qrSession,
        undefined,
      );
      const cookies = { [issued.name]: issued.value };
      const submit = async () => {
        await sharedCarts.acquireCheckout(SLUG, null, cookies);
        return orders.createOrder(
          SLUG,
          {
            customer: { email: 'amy@example.com', name: 'Amy' },
            invoice: { type: 'personal' },
            mode: 'counter',
            payment: 'Credit',
            sharedCart: true,
          } as CreateOrderDto,
          null,
          'zh-TW',
          null,
          qrSession,
          cookies,
        );
      };
      await sharedCarts.addItems(
        SLUG,
        {
          items: [
            { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
          ],
        },
        null,
        cookies,
      );
      const { id } = await submit();
      await orders.cancelOrders([id]);
      await pool.query(
        `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration) values ($1, $1, 'aio')`,
        [id],
      );

      const [paid, reordered] = await Promise.allSettled([
        new Promise((resolve) => setTimeout(resolve, index * 3)).then(() =>
          orders.recordPaymentResult({
            MerchantTradeNo: id,
            PaymentDate: '',
            RtnCode: '1',
            RtnMsg: '交易成功',
            TradeAmt: '100',
            TradeNo: `t-${id}`,
          }),
        ),
        submit(),
      ]);

      return { paid, reordered };
    });

    expect(rejectedCodes(results)).toEqual([]);
    for (const { paid, reordered } of fulfilled(results))
      expect(paid).toEqual({
        status: 'fulfilled',
        value: reordered.status === 'fulfilled' ? 'refundPending' : 'handled',
      });
  });

  it('付款到帳時同時回到點餐頁取消，不是照單製作就是退款並放回餐點', async () => {
    const qrSession = issueOrderQrSession(
      ORG,
      QR_SECRET,
      'counter',
      null,
    ).value;

    const results = await times(CONCURRENCY, async (index) => {
      const { issued } = await sharedCarts.create(
        SLUG,
        { avatar: 'cat', mode: 'counter', nickname: '小明' },
        null,
        qrSession,
        undefined,
      );
      const cookies = { [issued.name]: issued.value };
      const submit = async () => {
        await sharedCarts.acquireCheckout(SLUG, null, cookies);
        return orders.createOrder(
          SLUG,
          {
            customer: { email: 'amy@example.com', name: 'Amy' },
            invoice: { type: 'personal' },
            mode: 'counter',
            payment: 'Credit',
            sharedCart: true,
          } as CreateOrderDto,
          null,
          'zh-TW',
          null,
          qrSession,
          cookies,
        );
      };
      await sharedCarts.addItems(
        SLUG,
        {
          items: [
            { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
          ],
        },
        null,
        cookies,
      );
      const { id } = await submit();
      await pool.query(
        `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration) values ($1, $1, 'aio')`,
        [id],
      );

      const [paid, ...cancelled] = await Promise.all([
        new Promise((resolve) => setTimeout(resolve, index * 2)).then(() =>
          orders.recordPaymentResult({
            MerchantTradeNo: id,
            PaymentDate: '',
            RtnCode: '1',
            RtnMsg: '交易成功',
            TradeAmt: '100',
            TradeNo: `t-${id}`,
          }),
        ),
        orders.cancelUnpaidOrder(id),
        orders.cancelUnpaidOrder(id),
      ]);
      const { cart } = await sharedCarts.findCurrent(SLUG, null, cookies);

      return { cancelled, items: cart.items.length, paid };
    });

    expect(rejectedCodes(results)).toEqual([]);
    for (const { cancelled, items, paid } of fulfilled(results)) {
      const isCancelled = paid === 'refundPending';
      expect(paid).toBe(isCancelled ? 'refundPending' : 'handled');
      expect(cancelled.filter(Boolean)).toHaveLength(isCancelled ? 1 : 0);
      expect(items).toBe(isCancelled ? 1 : 0);
    }
  });

  it('共享點餐付款失敗時同時送出另一筆付款，不會又放回餐點又扣款', async () => {
    const qrSession = issueOrderQrSession(
      ORG,
      QR_SECRET,
      'counter',
      null,
    ).value;

    const results = await times(CONCURRENCY, async (index) => {
      const { issued } = await sharedCarts.create(
        SLUG,
        { avatar: 'cat', mode: 'counter', nickname: '小明' },
        null,
        qrSession,
        undefined,
      );
      const cookies = { [issued.name]: issued.value };
      const submit = async () => {
        await sharedCarts.acquireCheckout(SLUG, null, cookies);
        return orders.createOrder(
          SLUG,
          {
            customer: { email: 'amy@example.com', name: 'Amy' },
            invoice: { type: 'personal' },
            mode: 'counter',
            payment: 'Credit',
            sharedCart: true,
          } as CreateOrderDto,
          null,
          'zh-TW',
          null,
          qrSession,
          cookies,
        );
      };
      await sharedCarts.addItems(
        SLUG,
        {
          items: [
            { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
          ],
        },
        null,
        cookies,
      );
      const { id } = await submit();
      await pool.query(
        `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, payment_requested_at, created_at) values
          ($1 || '-typing', $1, 'embedded', null, now() - interval '20 minutes'),
          ($1 || '-sent', $1, 'embedded', now(), now())`,
        [id],
      );

      const [failed, sent] = await Promise.allSettled([
        new Promise((resolve) => setTimeout(resolve, index)).then(() =>
          orders.recordPaymentResult({
            MerchantTradeNo: `${id}-sent`,
            PaymentDate: '',
            RtnCode: '10100248',
            RtnMsg: '拒絕交易',
            TradeAmt: '100',
            TradeNo: `t-${id}`,
          }),
        ),
        orders.startEmbeddedPayment(`${id}-typing`, null, orderAccessToken(id)),
      ]);

      return { failed, sent };
    });

    expect(rejectedCodes(results)).toEqual([]);
    for (const { failed, sent } of fulfilled(results))
      expect(failed).toEqual({
        status: 'fulfilled',
        value: sent.status === 'fulfilled' ? 'held' : 'handled',
      });
  });

  it('同一位客人同時下多張限量自取訂單，只有一張佔住份數', async () => {
    await pool.query(
      `update offer set inventory_level = '{"value":100}' where menu_item_id = 'latte'`,
    );

    const results = await times(CONCURRENCY, () =>
      placeOrder({ pickup: true }),
    );

    expect(fulfilled(results)).toHaveLength(1);
    expect(rejectedCodes(results)).toEqual(
      repeat('unpaidLimitedOrder', CONCURRENCY - 1),
    );
    expect(
      await rows(
        `select (inventory_level ->> 'value')::int as remaining from offer where menu_item_id = 'latte'`,
      ),
    ).toEqual([{ remaining: 99 }]);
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

  const addPartnerCode = async (totalLimit?: number) => {
    const plan = await partnerPlans.create({
      commissionType: 'percentage',
      commissionValue: 10,
      name: '一般',
    });
    const partner = await partners.create({
      commissionPlanId: plan.id,
      name: 'Amy',
    });
    await partners.createCode(partner.id, {
      code: 'AMY',
      discountType: 'fixed',
      discountValue: 10,
      totalLimit,
    });

    return partner.id;
  };

  it('限量 3 張的合作碼同時領取，只發出 3 張', async () => {
    await addPartnerCode(3);

    const results = await times(CONCURRENCY, (index) =>
      partnerCodes.claim('AMY', `u${index}`),
    );

    expect(rejectedCodes(results)).toEqual(repeat('usedUp', CONCURRENCY - 3));
    expect(await rows('select id from user_coupon')).toHaveLength(3);
  });

  it('同一人同時領取合作碼又輸入代碼下單，只得到一次優惠', async () => {
    await addPartnerCode();

    await times<unknown>(CONCURRENCY, (index) =>
      index % 2
        ? partnerCodes.claim('AMY', 'u0')
        : placeOrder({ discountCode: 'AMY', userId: 'u0' }),
    );

    expect(
      (await rows('select id from "order" where discount > 0')).length,
    ).toBeLessThanOrEqual(1);
    await placeOrder({ discountCode: 'AMY', userId: 'u0' }).catch(() => null);
    expect(await rows('select order_id from partner_order')).toHaveLength(1);
    expect(await rows('select used_count from coupon')).toEqual([
      { used_count: 1 },
    ]);
  });

  it('分潤同時結算與登記付款多次，只結算一次、只付一次', async () => {
    const partnerId = await addPartnerCode();
    await placeOrder({ discountCode: 'AMY', userId: 'u0' });
    await pool.query(
      `update "order" set order_status = 'OrderDelivered', payment_date = now() - interval '2 months'`,
    );

    const settled = await times(CONCURRENCY, () =>
      settlements.settlePreviousMonth(),
    );

    expect(fulfilled(settled).filter(Boolean)).toEqual([1]);
    expect(
      await rows('select order_id from partner_settlement_item'),
    ).toHaveLength(1);
    const [{ id, payable }] = await settlements.findByPartner(partnerId);
    expect(payable).toBe(9);

    const paid = await times(CONCURRENCY, () =>
      settlements.pay(id, new Date().toISOString().slice(0, 10)),
    );

    expect(rejectedCodes(paid)).toEqual(repeat('alreadyPaid', CONCURRENCY - 1));
  });

  it('同一張進貨單同時登記到多張帳單，只成立一張', async () => {
    await pool.query(
      `insert into supplier (id, organization_id, name) values ('farm', '${ORG}', '牧場')`,
    );
    const { id } = await inventory.receive(
      ORG,
      {
        items: [{ ingredientId: 'beans', quantity: '100' }],
        supplierId: 'farm',
      },
      null,
    );

    const results = await times(CONCURRENCY, () =>
      supplierBills.create(
        ORG,
        {
          dueOn: '2027-01-31',
          inputTaxDeductible: false,
          receiptIds: [id],
          supplierId: 'farm',
          taxAmount: '0',
          totalAmount: '500',
        },
        'u0',
      ),
    );

    expect(rejectedCodes(results)).toEqual(
      repeat('supplierBillReceiptUnavailable', CONCURRENCY - 1),
    );
    expect(await rows('select id from supplier_bill')).toHaveLength(1);
  });

  it('停用批次時同時有人下單，可用庫存仍等於未停用批次的剩餘量', async () => {
    await pool.query(
      `update ingredient set inventory_level = 0 where id = 'beans'`,
    );
    for (const supplierLotNumber of ['bad', 'good'])
      await inventory.receive(
        ORG,
        {
          items: [
            { ingredientId: 'beans', quantity: '500', supplierLotNumber },
          ],
        },
        null,
      );
    const lot = (await inventory.findLots('beans', true)).find(
      ({ supplierLotNumber }) => supplierLotNumber === 'bad',
    )!;

    const results = await times<unknown>(CONCURRENCY, (index) =>
      index === 4
        ? inventory.holdLot('beans', lot.id, { reason: '回收' }, 'u0')
        : placeOrder(),
    );

    expect(rejectedCodes(results)).toEqual([]);
    const lots = await inventory.findLots('beans', true);
    const held = lots.find(({ id }) => id === lot.id)!;
    const available = lots.find(({ id }) => id !== lot.id)!;
    expect(Number(held.remaining)).toBe(0);
    expect(await beans()).toBe(Number(available.remaining));
    expect(await beans()).toBe(
      1000 - Number(held.heldQuantity) - 18 * (CONCURRENCY - 1),
    );
  });

  it('同一張調撥單同時點收與取消，只有一個成功，兩店庫存合計不變', async () => {
    await pool.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('other', '二店', 'two', now(), 'TW', '桃園市', '大園區', '二路');
       insert into ingredient (id, organization_id, name, unit_code) values ('beans-2', 'other', '{"zh-TW":"咖啡豆"}', 'GRM');`,
    );
    const { id, items } = await transfers.send(
      ORG,
      {
        items: [{ ingredientId: 'beans', quantity: '300' }],
        toOrganizationId: 'other',
      },
      null,
      true,
      'u0',
    );

    const results = await times<unknown>(CONCURRENCY, (index) =>
      index % 2
        ? transfers.cancel(ORG, id, true, 'u0')
        : transfers.receive(
            'other',
            id,
            {
              items: [
                {
                  id: items[0].id,
                  ingredientId: 'beans-2',
                  receivedQuantity: '300',
                },
              ],
            },
            true,
            'u1',
          ),
    );

    expect(rejectedCodes(results)).toEqual(
      repeat('transferNotInTransit', CONCURRENCY - 1),
    );
    const [{ total }] = await rows<{ total: string }>(
      'select sum(inventory_level) as total from ingredient',
    );
    expect(Number(total)).toBe(1000);
  });

  it('兩店同時互相調撥同樣的食材，不會互相卡住', async () => {
    await pool.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('other', '二店', 'two', now(), 'TW', '桃園市', '大園區', '二路');
       insert into ingredient (id, organization_id, name, unit_code, inventory_level) values ('beans-2', 'other', '{"zh-TW":"咖啡豆"}', 'GRM', 1000);`,
    );
    const stores = [
      { ingredientId: 'beans', organizationId: ORG },
      { ingredientId: 'beans-2', organizationId: 'other' },
    ];

    const results = await times(CONCURRENCY, async (index) => {
      const from = stores[index % 2];
      const to = stores[(index + 1) % 2];
      const { id, items } = await transfers.send(
        from.organizationId,
        {
          items: [{ ingredientId: from.ingredientId, quantity: '10' }],
          toOrganizationId: to.organizationId,
        },
        null,
        true,
        'u0',
      );
      await transfers.receive(
        to.organizationId,
        id,
        {
          items: [
            {
              id: items[0].id,
              ingredientId: to.ingredientId,
              receivedQuantity: '8',
              shortageReason: index % 4 < 2 ? 'damaged' : 'notSent',
            },
          ],
        },
        true,
        'u1',
      );
    });

    expect(rejectedCodes(results)).toEqual([]);
    const [{ total }] = await rows<{ total: string }>(
      'select sum(inventory_level) as total from ingredient',
    );
    expect(Number(total)).toBe(2000 - 2 * 6);
  });

  it('同一桌同時呼叫只留一筆，多位店員同時接手只有一人接到', async () => {
    const session = issueOrderQrSession(ORG, QR_SECRET, 'dineIn', 1).value;

    await times(CONCURRENCY, () =>
      serviceCalls.create(SLUG, session, 'assistance'),
    );
    const calls = await serviceCalls.findActive(ORG);
    expect(calls).toHaveLength(1);

    const results = await times(CONCURRENCY, (index) =>
      serviceCalls.accept(ORG, calls[0].id, `u${index}`),
    );

    expect(rejectedCodes(results)).toEqual(
      repeat('serviceCallAlreadyAccepted', CONCURRENCY - 1),
    );
  });

  it('標籤機同時來取單，每一份只排入一張杯貼', async () => {
    const { id } = await placeOrder();
    await pool.query(
      `update "order" set mode = 'pickup', order_status = 'OrderProcessing', fired_at = now()`,
    );
    await pool.query('update order_item set order_quantity = 3');

    const results = await times(CONCURRENCY, () => labels.next(ORG));

    expect(rejectedCodes(results)).toEqual([]);
    expect(
      await rows('select order_id, unit from order_label_job order by unit'),
    ).toEqual([1, 2, 3].map((unit) => ({ order_id: id, unit })));
  });

  it('兩台伺服器同時寄通知信，每位會員只收到一封', async () => {
    await pool.query(
      'update "user" set email_verified = true, email_subscribed = true',
    );
    const { id } = await campaigns.create(
      {
        actionLabel: null,
        actionPath: null,
        body: { 'zh-TW': '內容' },
        subject: { 'zh-TW': '主旨' },
      },
      'u0',
    );
    await campaigns.send(id);

    await times(CONCURRENCY, () => campaignSender.sendDue());

    expect(
      sendEmailCampaign.mock.calls.map(([userId]) => userId as string).sort(),
    ).toEqual(Array.from({ length: CONCURRENCY }, (_, index) => `u${index}`));
  });
});
