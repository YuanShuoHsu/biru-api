import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { testInvoiceMerchants } from '../../test/ecpay-merchants.js';
import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import type { TicketOrder } from '../ecpay/services/ecpay-ticket.service.js';
import { EcpayRejectedError } from '../ecpay/utils/ecpay.js';
import { LeaderboardsService } from '../leaderboards/leaderboards.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import type {
  CreateOrderDto,
  CreateOrderItemDto,
} from '../orders/dto/create-order.dto.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';
import { issueOrderQrSession } from '../orders/order-qr-token.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { findSelfCancellableOrders } from '../orders/self-cancellable-orders.js';
import { PointsService } from '../points/points.service.js';

import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidSettingsService } from './prepaid-settings.service.js';
import { PrepaidTicketRedemptionService } from './prepaid-ticket-redemption.service.js';

const QR_SECRET = 'qr-secret';
const DAY_MS = 24 * 60 * 60 * 1000;
const OWN_CUP = { cup: ['own-cup'] };

const line = (
  menuItemId: string,
  overrides: Partial<CreateOrderItemDto> = {},
): CreateOrderItemDto => ({
  addOns: [],
  menuItemId,
  modifiers: {},
  quantity: 1,
  ...overrides,
});

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { getResponse: () => { code: string } }) =>
      error.getResponse().code,
  );

describe('預購券的兌換與取消', () => {
  let client: PGlite;
  let coupons: CouponsService;
  let db: DrizzleDB;
  let orders: OrdersService;
  let plans: PrepaidPlansService;
  let points: PointsService;
  let redemptions: PrepaidTicketRedemptionService;
  let refunds: EcpayOrderRefundService;

  const ecpay = {
    isAvailable: true,
    cancelRedemption: vi.fn(),
    findOrder: vi.fn(),
    redeem: vi.fn(),
  };

  const rows = async <T>(query: string, params: unknown[] = []) =>
    (await client.query<T>(query, params)).rows;

  const ticketRows = () =>
    rows<{
      id: string;
      redeemed: boolean;
      reserved: boolean;
      status: string;
      type: string;
    }>(
      `select id, type, status, redemption_item_id is not null as reserved, redeemed_at is not null as redeemed from prepaid_ticket order by id`,
    );

  const ticketOf = async (id: string) =>
    (await ticketRows()).find((ticket) => ticket.id === id);

  const giveTickets = async (
    userId: string,
    { catalogItemId = 'latte', gift = 0, paid = 1, prefix = userId } = {},
  ) => {
    await client.exec(
      `insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, gift_quantity, unit_price) values ('plan-${prefix}', '{"zh-TW":"方案"}', '${catalogItemId}', 5, 1, 100);
       insert into "order" (id, seller_id, customer, mode, order_number, order_status, payment_method, payment_date, subtotal, user_id, prepaid_plan_id, merchant_trade_no)
         values ('buy-${prefix}', 'org', '{"name":"客人"}', 'counter', 'P1', 'OrderDelivered', 'Credit', now(), 500, '${userId}', 'plan-${prefix}', 'MTN-${prefix}');
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price) values ('item-${prefix}', 'buy-${prefix}', '${catalogItemId}', '方案', 5, 100);
       insert into prepaid_purchase (order_id, gift_quantity, issued_at) values ('buy-${prefix}', 1, now());`,
    );
    for (let index = 1; index <= paid; index += 1)
      await client.query(
        `insert into prepaid_ticket (id, order_id, type, ticket_no, write_off_no) values ($1, $2, 'paid', $3, $4)`,
        [
          `${prefix}-paid-${index}`,
          `buy-${prefix}`,
          `T-${prefix}-${index}`,
          `W-${prefix}-${index}`,
        ],
      );
    for (let index = 1; index <= gift; index += 1)
      await client.query(
        `insert into prepaid_ticket (id, order_id, type) values ($1, $2, 'gift')`,
        [`${prefix}-gift-${index}`, `buy-${prefix}`],
      );
  };

  const place = (
    items: CreateOrderItemDto[],
    {
      userId = 'ann',
      organization = 'org',
      ...overrides
    }: Partial<CreateOrderDto> & {
      organization?: string;
      userId?: string | null;
    } = {},
  ) =>
    orders.createOrder(
      organization,
      {
        customer: { email: 'ann@example.com', name: 'Ann' },
        invoice: { type: 'personal' },
        items,
        mode: 'counter',
        payment: 'Credit',
        ...overrides,
      } as CreateOrderDto,
      userId,
      'zh-TW',
      null,
      issueOrderQrSession(organization, QR_SECRET, 'counter', null).value,
    );

  const serve = async (orderId: string) => {
    await client.query(
      `update "order" set order_status = 'OrderPickupAvailable', payment_date = coalesce(payment_date, now()) where id = $1`,
      [orderId],
    );
    await redemptions.settle(orderId);
  };

  const refundOrder = (
    orderId: string,
    items?: { orderItemId: string; quantity: number }[],
  ) =>
    refunds.refundOrder(
      'org',
      orderId,
      { items, reasonCode: 'customerCancelled' } as never,
      undefined,
    );

  const ageSettlements = () =>
    client.exec(
      `update prepaid_ticket set settle_checked_at = settle_checked_at - interval '6 minutes'`,
    );

  const statusAtEcpay = (
    ticketNo: string,
    status: TicketOrder['tickets'][number]['status'],
  ) =>
    ecpay.findOrder.mockResolvedValue({
      status: 'issued',
      remark: null,
      escrowExpiredDate: null,
      tickets: [{ itemName: '', price: 100, status, ticketNo, writeOffNo: '' }],
    } satisfies TicketOrder);

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-test-secret-test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    const events = new EventEmitter2();
    const pricing = new OrderPricingService(db);
    const inventory = {
      consume: () =>
        Promise.resolve({ lowStock: [], offerStockChanged: false }),
      restoreAll: () => Promise.resolve(false),
    };
    const menuStock = {
      refresh: () => Promise.resolve(),
      resetDailyLimits: () => Promise.resolve(0),
    };
    points = new PointsService(db, {} as never, new MemberTiersService(db));
    coupons = new CouponsService(db, pricing);
    orders = new OrdersService(
      db,
      coupons,
      inventory as never,
      pricing,
      new OrderQrService(db),
      events,
      menuStock as never,
      {} as never,
      points,
      { schedule: (_tx: unknown, placed: unknown[]) => placed } as never,
    );
    plans = new PrepaidPlansService(
      db,
      orders,
      new PrepaidSettingsService(db, ecpay as never),
    );
    redemptions = new PrepaidTicketRedemptionService(db, ecpay as never);
    refunds = new EcpayOrderRefundService(
      db,
      { isAvailable: false } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      coupons,
      inventory as never,
      points,
      events,
      { t: (key: string) => key } as never,
      menuStock as never,
      {} as never,
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'org', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('second', 'Biru 2', 'second', now(), 'TW', '桃園市', '大園區', '中正東路二段');
       insert into organization_operating_type (organization_id, operating_type) select id, 'direct' from organization;
       insert into organization_qr_secret (organization_id, secret) select id, '${QR_SECRET}' from organization;
       insert into "user" (id, name, first_name, email) values ('ann', 'Ann', 'Ann', 'ann@example.com'), ('bob', 'Bob', 'Bob', 'bob@example.com');
       insert into catalog_modifier_group (id, display_name, max_selection_count) values ('cup', '{"zh-TW":"杯子"}', 1), ('extra', '{"zh-TW":"加料"}', 1);
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment, customer_provided_cup) values ('own-cup', 'cup', '{"zh-TW":"自備杯"}', null, true), ('pearl', 'extra', '{"zh-TW":"珍珠"}', 10, false);
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}'), ('cake', '{"zh-TW":"蛋糕"}'), ('set', '{"zh-TW":"早午餐套餐"}');
       insert into catalog_item_modifier_group (id, catalog_item_id, catalog_modifier_group_id) values ('latte-cup', 'latte', 'cup'), ('latte-extra', 'latte', 'extra');
       insert into catalog_item_combo_group (id, catalog_item_id, display_name) values ('drink', 'set', '{"zh-TW":"飲品"}');
       insert into catalog_item_combo_choice (id, catalog_item_combo_group_id, choice_catalog_item_id, price_adjustment) values ('drink-latte', 'drink', 'latte', 20);
       insert into coupon (id, code, discount_type, discount_value, is_public) values ('half', 'HALF', 'percentage', 50, true);
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}'), ('menu-second', 'second', '{"zh-TW":"菜單"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte'), ('cake', 'menu', 'cake'), ('set', 'menu', 'set'), ('latte-second', 'menu-second', 'latte');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 120, now()), ('cake-offer', 'cake', 80, now()), ('set-offer', 'set', 250, now()), ('latte-second-offer', 'latte-second', 130, now());`,
    );
  }, 120_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    ecpay.redeem.mockReset().mockResolvedValue(undefined);
    ecpay.cancelRedemption.mockReset().mockResolvedValue(undefined);
    ecpay.findOrder.mockReset();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await client.exec(
      `delete from point_transaction; delete from member_tier_history; delete from member_tier_status; delete from user_coupon; update prepaid_ticket set replaces_ticket_id = null; delete from prepaid_ticket; delete from prepaid_purchase; delete from refund; delete from invoice; delete from "order"; delete from prepaid_plan; delete from coupon where id <> 'half'; update coupon set used_count = 0;`,
    );
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  describe('下單', () => {
    it('券抵掉品項售價，加料照收，剩下的份數照原價', async () => {
      await giveTickets('ann');

      const created = await place([
        line('latte', {
          modifiers: { extra: ['pearl'] },
          prepaidQuantity: 1,
          quantity: 2,
        }),
      ]);

      expect(created).toMatchObject({ subtotal: '140.00', total: '140.00' });
      expect(
        created.items
          .map(({ orderQuantity, prepaidUnitPrice, unitPrice }) => [
            orderQuantity,
            prepaidUnitPrice && Number(prepaidUnitPrice),
            Number(unitPrice),
          ])
          .sort((a, b) => Number(a[2]) - Number(b[2])),
      ).toEqual([
        [1, 120, 10],
        [1, null, 130],
      ]);
      expect(await ticketOf('ann-paid-1')).toMatchObject({
        reserved: true,
        status: 'unused',
      });
      expect((await plans.findMine('ann'))[0].tickets).toMatchObject([
        { isReserved: true, status: 'unused' },
      ]);
    });

    it('整張單都用券時直接成立，不用付款也不開發票', async () => {
      await giveTickets('ann');

      expect(
        await place([line('latte', { prepaidQuantity: 1 })]),
      ).toMatchObject({
        invoice: null,
        orderStatus: 'OrderProcessing',
        total: '0.00',
      });
    });

    it('先用付費的券，贈送的券最後才用', async () => {
      await giveTickets('ann', { gift: 1, paid: 1 });

      await place([line('latte', { prepaidQuantity: 1 })]);
      expect(await ticketOf('ann-gift-1')).toMatchObject({ reserved: false });

      await place([line('latte', { prepaidQuantity: 1 })]);
      expect(await ticketOf('ann-gift-1')).toMatchObject({ reserved: true });
    });

    it('一次買多組時先用完前一組的付費券', async () => {
      await giveTickets('ann', { gift: 0, paid: 4 });
      await client.exec(
        `update prepaid_ticket set set_number = 2 where id in ('ann-paid-1', 'ann-paid-3')`,
      );

      await place([line('latte', { prepaidQuantity: 2, quantity: 2 })]);

      for (const [id, reserved] of [
        ['ann-paid-1', false],
        ['ann-paid-2', true],
        ['ann-paid-3', false],
        ['ann-paid-4', true],
      ] as const)
        expect(await ticketOf(id)).toMatchObject({ reserved });
    });

    it('可以在別間門市用', async () => {
      await giveTickets('ann');

      expect(
        await place([line('latte-second', { prepaidQuantity: 1 })], {
          organization: 'second',
        }),
      ).toMatchObject({ total: '0.00' });
    });

    it('加盟門市不能用券', async () => {
      await giveTickets('ann');
      await client.exec(
        `insert into organization_operating_type (organization_id, operating_type) values ('second', 'franchise')
           on conflict (organization_id) do update set operating_type = excluded.operating_type`,
      );
      try {
        expect(
          await errorOf(
            place([line('latte-second', { prepaidQuantity: 1 })], {
              organization: 'second',
              payment: 'Cash',
            }),
          ),
        ).toBe('prepaidTicketStoreUnavailable');
        expect(await ticketOf('ann-paid-1')).toMatchObject({ reserved: false });
      } finally {
        await client.exec(
          `update organization_operating_type set operating_type = 'direct' where organization_id = 'second'`,
        );
      }
    });

    it.each([
      ['沒登入', null, 1, 'prepaidTicketMembersOnly'],
      ['券是別人的', 'bob', 1, 'prepaidTicketsInsufficient'],
      ['券不夠', 'ann', 2, 'prepaidTicketsInsufficient'],
      ['超過品項的數量', 'ann', 3, 'prepaidQuantityInvalid'],
    ])('%s時不能下單', async (_, userId, prepaidQuantity, code) => {
      await giveTickets('ann');

      expect(
        await errorOf(
          place([line('latte', { prepaidQuantity, quantity: 2 })], { userId }),
        ),
      ).toBe(code);
      expect(await ticketOf('ann-paid-1')).toMatchObject({ reserved: false });
    });

    it('兩張訂單搶同一張券時只有一張成立', async () => {
      await giveTickets('ann');
      const order = () => place([line('latte', { prepaidQuantity: 1 })]);

      const results = await Promise.all([errorOf(order()), errorOf(order())]);

      expect(results.filter(Boolean)).toEqual(['prepaidTicketsInsufficient']);
    });

    it('套餐券抵套餐售價，選項加價照收', async () => {
      await giveTickets('ann', { catalogItemId: 'set' });

      const created = await place([
        line('set', {
          addOns: [
            {
              comboGroupId: 'drink',
              menuItemId: 'latte',
              modifiers: { cup: ['own-cup'] },
            },
          ],
          prepaidQuantity: 1,
        }),
      ]);

      expect(created).toMatchObject({
        ownCupDiscount: '5.00',
        subtotal: '20.00',
        total: '15.00',
      });
    });

    it('用券的份不套優惠券', async () => {
      await giveTickets('ann');
      const items = [
        line('latte', { modifiers: { extra: ['pearl'] }, prepaidQuantity: 1 }),
        line('cake'),
      ];

      const created = await place(items, { discountCode: 'HALF' });

      expect(created).toMatchObject({
        discount: '40.00',
        subtotal: '90.00',
        total: '50.00',
      });
      await expect(
        coupons.validate(
          'org',
          { code: 'HALF', items: [line('cake')], mode: 'counter' },
          'ann',
        ),
      ).resolves.toMatchObject({ discount: '40.00', ownCupDiscount: '0.00' });
    });
  });

  describe('自備杯 5 元', () => {
    it('先從同一張單的其他金額折，折讓分攤到有收錢的品項', async () => {
      await giveTickets('ann');

      const created = await place([
        line('latte', { modifiers: OWN_CUP, prepaidQuantity: 1 }),
        line('cake'),
      ]);
      await serve(created.id);

      expect(created).toMatchObject({
        discount: '5.00',
        discountCode: null,
        ownCupDiscount: '5.00',
        total: '75.00',
      });
      expect(
        await rows(
          `select menu_item_id, discount from order_item where order_id = $1 order by menu_item_id`,
          [created.id],
        ),
      ).toEqual([
        { discount: '5.00', menu_item_id: 'cake' },
        { discount: '0.00', menu_item_id: 'latte' },
      ]);
      expect(await coupons.getAvailable('org', 'ann')).not.toContainEqual(
        expect.objectContaining({ code: 'OWNCUP5' }),
      );
    });

    it('沒得折時，餐點可取後發 5 元優惠券，下次能用', async () => {
      await giveTickets('ann', { gift: 1, paid: 1 });

      const created = await place([
        line('latte', { modifiers: OWN_CUP, prepaidQuantity: 2, quantity: 2 }),
      ]);
      expect(await rows(`select 1 from user_coupon`)).toEqual([]);

      await serve(created.id);
      await redemptions.settle(created.id);
      // 贈送的券沒有付錢，不退
      expect(
        await rows(`select source, source_prepaid_ticket_id from user_coupon`),
      ).toEqual([{ source: 'ownCup', source_prepaid_ticket_id: 'ann-paid-1' }]);

      expect(
        await place([line('cake')], { discountCode: 'OWNCUP5' }),
      ).toMatchObject({ total: '75.00' });
      expect(
        await errorOf(
          place([line('cake')], { discountCode: 'OWNCUP5', userId: 'bob' }),
        ),
      ).toBe('walletOnly');
    });

    it('代碼已被別張優惠券用掉時改用別的代碼', async () => {
      await giveTickets('ann');
      await client.exec(
        `insert into coupon (id, code, discount_type, discount_value) values ('taken', 'owncup5', 'fixed', 1)`,
      );

      const { id } = await place([
        line('latte', { modifiers: OWN_CUP, prepaidQuantity: 1 }),
      ]);
      await serve(id);

      expect(
        await rows(`select code from coupon where id = 'own-cup'`),
      ).toEqual([{ code: expect.stringMatching(/^OWNCUP5-[0-9A-F]{6}$/) }]);
    });
  });

  describe('會員消費', () => {
    const balance = async () => (await points.getAllMine('ann')).balance;

    const spending = async () => {
      const query = { period: 'all', scope: 'brand' as const };
      const ranks = await new LeaderboardsService(db, {} as never).listMine(
        'ann',
        query,
      );
      return ranks.find(({ board }) => board === 'spending')?.value;
    };

    const itemsOf = (orderId: string) =>
      rows<{ id: string; type: string }>(
        `select order_item.id, prepaid_ticket.type from order_item join prepaid_ticket on redemption_item_id = order_item.id where order_item.order_id = $1`,
        [orderId],
      );

    it('買券不給點數也不算消費，用付費券才照售價算，贈送的券不算', async () => {
      await giveTickets('ann', { gift: 1, paid: 1 });
      await db.transaction((tx) => points.earnForOrder(tx, 'buy-ann'));
      expect([await balance(), await spending()]).toEqual([0, 0]);
      expect(await points.expectedPoints(['buy-ann'])).toEqual(new Map());

      const paid = await place([line('latte', { prepaidQuantity: 1 })]);
      expect([await balance(), await spending()]).toEqual([2, 100]);
      expect(paid.expectedPoints).toBe(2);

      const gift = await place([line('latte', { prepaidQuantity: 1 })]);
      expect([await balance(), await spending()]).toEqual([2, 100]);
      expect(gift.expectedPoints).toBe(0);
    });

    it('加價與付費券合計後才換算，結帳前的預估相同', async () => {
      await giveTickets('ann');
      const items = [
        line('latte', {
          modifiers: { extra: ['pearl'] },
          prepaidQuantity: 1,
          quantity: 2,
        }),
      ];

      await expect(
        orders.estimatePoints('org', { items, mode: 'counter' }, 'ann'),
      ).resolves.toEqual({ expectedPoints: 4 });
      expect((await place(items)).expectedPoints).toBe(4);
    });

    it('部分退款只收回歸還的付費券，先還贈送的券時不收回', async () => {
      await giveTickets('ann', { gift: 1, paid: 2 });
      const { id } = await place([
        line('latte', { prepaidQuantity: 3, quantity: 3 }),
      ]);
      expect([await balance(), await spending()]).toEqual([4, 200]);
      const [item] = await itemsOf(id);
      const refundOne = () =>
        refundOrder(id, [{ orderItemId: item.id, quantity: 1 }]);

      await refundOne();
      expect([await balance(), await spending()]).toEqual([4, 200]);

      await refundOne();
      expect([await balance(), await spending()]).toEqual([2, 100]);
      expect(await points.expectedPoints([id])).toEqual(new Map([[id, 2]]));

      await refundOne();
      expect([await balance(), await spending()]).toEqual([0, 0]);
    });

    it('全用付費券的預約單還能自行取消時，給的貓罐頭先不能用', async () => {
      await giveTickets('ann');
      const { id } = await place([line('latte', { prepaidQuantity: 1 })]);
      await client.query(
        `update "order" set mode = 'pickup', order_status = 'OrderProcessing', fired_at = null, fire_at = now() + interval '1 day', pickup_time = now() + interval '1 day' where id = $1`,
        [id],
      );

      expect(await findSelfCancellableOrders(db, 'ann')).toMatchObject([
        { id },
      ]);
    });

    it('隔天才取消而補發的券，用掉時才再算一次', async () => {
      await giveTickets('ann');
      const { id } = await place([line('latte', { prepaidQuantity: 1 })]);
      await serve(id);
      await refundOrder(id);
      statusAtEcpay('T-ann-1', 'redeemed');
      vi.useFakeTimers({ now: Date.now() + DAY_MS, toFake: ['Date'] });
      await redemptions.settleUnsettled();
      vi.useRealTimers();
      expect([await balance(), await spending()]).toEqual([0, 0]);

      await place([line('latte', { prepaidQuantity: 1 })]);
      expect([await balance(), await spending()]).toEqual([2, 100]);
    });

    it('滿額券同樣看用掉的付費券，不看買券', async () => {
      await client.exec(
        `insert into coupon (id, code, discount_type, discount_value, issue_trigger, issue_min_spend, created_at) values ('spend', 'SPEND', 'fixed', 30, 'spend', 200, now() - interval '1 day')`,
      );
      const spendCoupons = async () =>
        (await coupons.getAllMine('ann')).filter(
          ({ source }) => source === 'spend',
        ).length;
      await giveTickets('ann', { paid: 2 });
      expect(await spendCoupons()).toBe(0);

      const { id } = await place([
        line('latte', { prepaidQuantity: 2, quantity: 2 }),
      ]);
      expect(await spendCoupons()).toBe(1);

      const [item] = await itemsOf(id);
      await refundOrder(id, [{ orderItemId: item.id, quantity: 1 }]);
      expect(await spendCoupons()).toBe(0);
    });
  });

  describe('試算', () => {
    it('列出券抵的金額與自備杯的 5 元', async () => {
      await giveTickets('ann');

      await expect(
        orders.quote(
          'org',
          {
            items: [
              line('latte', {
                modifiers: { ...OWN_CUP, extra: ['pearl'] },
                prepaidQuantity: 1,
              }),
            ],
            mode: 'counter',
          },
          'ann',
        ),
      ).resolves.toEqual({
        items: [
          {
            amount: '10.00',
            menuItemName: null,
            prepaidDiscount: '115.00',
            promotions: [],
            staffMealDiscount: '0.00',
            unavailable: null,
            unitPrice: '125.00',
          },
        ],
        ownCupCouponQuantity: 0,
        ownCupDiscount: '5.00',
        staffDiscount: null,
        staffMealBlockedBy: null,
        subtotal: '10.00',
        total: '5.00',
      });
    });

    it('券不夠時只有用券的品項不能計價', async () => {
      const quote = await orders.quote(
        'org',
        {
          items: [line('latte', { prepaidQuantity: 1 }), line('cake')],
          mode: 'counter',
        },
        'ann',
      );

      expect(quote).toMatchObject({
        items: [
          {
            amount: null,
            unavailable: { code: 'prepaidTicketsInsufficient' },
          },
          { amount: '80.00' },
        ],
        subtotal: '80.00',
      });
    });
  });

  describe('核銷', () => {
    it('餐點可取才向綠界核銷，每張只送一次；贈送的券不經過綠界', async () => {
      await giveTickets('ann', { gift: 1, paid: 1 });
      const { id } = await place([
        line('latte', { prepaidQuantity: 2, quantity: 2 }),
      ]);

      await redemptions.settleUnsettled();
      expect(ecpay.redeem).not.toHaveBeenCalled();

      await serve(id);
      await Promise.all([redemptions.settle(id), redemptions.settle(id)]);

      expect(ecpay.redeem).toHaveBeenCalledExactlyOnceWith('W-ann-1');
      expect(await ticketRows()).toMatchObject([
        { id: 'ann-gift-1', redeemed: true, status: 'redeemed' },
        { id: 'ann-paid-1', redeemed: true, status: 'redeemed' },
      ]);
    });

    it('綠界連不上時照常出餐，5 分鐘後重送；上次其實有成功就不再報錯', async () => {
      await giveTickets('ann');
      const { id } = await place([line('latte', { prepaidQuantity: 1 })]);
      ecpay.redeem.mockRejectedValueOnce(new Error('timeout'));

      await serve(id);
      await redemptions.settleUnsettled();
      expect(ecpay.redeem).toHaveBeenCalledOnce();
      expect(await ticketOf('ann-paid-1')).toMatchObject({ redeemed: false });
      expect(await rows(`select settle_error from prepaid_ticket`)).toEqual([
        { settle_error: 'timeout' },
      ]);

      await ageSettlements();
      ecpay.redeem.mockRejectedValueOnce(new EcpayRejectedError('已核銷'));
      statusAtEcpay('T-ann-1', 'redeemed');
      await redemptions.settleUnsettled();

      expect(ecpay.findOrder).toHaveBeenCalledExactlyOnceWith('MTN-ann');
      expect(await ticketOf('ann-paid-1')).toMatchObject({
        redeemed: true,
        status: 'redeemed',
      });
      expect(await rows(`select settle_error from prepaid_ticket`)).toEqual([
        { settle_error: null },
      ]);
    });

    it('退券被拒絕的券再拿來點餐時，清掉舊的退券錯誤', async () => {
      await giveTickets('ann');
      await client.exec(`update prepaid_ticket set settle_error = '退券失敗'`);

      await place([line('latte', { prepaidQuantity: 1 })]);

      expect(await ticketOf('ann-paid-1')).toMatchObject({ reserved: true });
      expect(await rows(`select settle_error from prepaid_ticket`)).toEqual([
        { settle_error: null },
      ]);
    });
  });

  describe('取消', () => {
    it('還沒做好就取消時直接還券，不動綠界', async () => {
      await giveTickets('ann');
      const unpaid = await place([
        line('latte', { prepaidQuantity: 1 }),
        line('cake'),
      ]);
      await orders.cancelOrders([unpaid.id]);
      expect(await ticketOf('ann-paid-1')).toMatchObject({ reserved: false });

      const free = await place([line('latte', { prepaidQuantity: 1 })]);
      await refundOrder(free.id);
      await redemptions.settleUnsettled();

      expect(
        await rows(`select order_status from "order" where id = $1`, [free.id]),
      ).toEqual([{ order_status: 'OrderReturned' }]);
      expect(await ticketOf('ann-paid-1')).toMatchObject({
        reserved: false,
        status: 'unused',
      });
      expect(ecpay.redeem).not.toHaveBeenCalled();
      expect(ecpay.cancelRedemption).not.toHaveBeenCalled();
    });

    it('取消後才付款時不補回用券的訂單，改退款', async () => {
      await giveTickets('ann');
      const { id } = await place([
        line('latte', { prepaidQuantity: 1 }),
        line('cake'),
      ]);
      await client.query(
        `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration) values ('LATE', $1, 'embedded')`,
        [id],
      );
      await orders.cancelOrders([id]);

      expect(
        await orders.recordPaymentResult({
          MerchantTradeNo: 'LATE',
          PaymentDate: '2026/12/23 12:00:00',
          RtnCode: '1',
          RtnMsg: '交易成功',
          TradeAmt: '80',
          TradeNo: 't-late',
        }),
      ).toBe('refundPending');
      expect(await ticketOf('ann-paid-1')).toMatchObject({ reserved: false });
    });

    it('核銷當天取消時向綠界取消核銷，並收回沒用過的 5 元優惠券', async () => {
      await giveTickets('ann');
      const { id } = await place([
        line('latte', { modifiers: OWN_CUP, prepaidQuantity: 1 }),
      ]);
      await serve(id);
      await refundOrder(id);
      expect(await rows(`select 1 from user_coupon`)).toEqual([]);

      await redemptions.settleUnsettled();
      await redemptions.settleUnsettled();

      expect(ecpay.cancelRedemption).toHaveBeenCalledExactlyOnceWith('W-ann-1');
      expect(await ticketRows()).toMatchObject([
        {
          id: 'ann-paid-1',
          redeemed: false,
          reserved: false,
          status: 'unused',
        },
      ]);
    });

    it('隔天才取消時補一張券，補發的券自備杯照樣退 5 元', async () => {
      await giveTickets('ann');
      const { id } = await place([line('latte', { prepaidQuantity: 1 })]);
      await serve(id);
      await refundOrder(id);
      statusAtEcpay('T-ann-1', 'redeemed');

      vi.useFakeTimers({ now: Date.now() + DAY_MS, toFake: ['Date'] });
      await redemptions.settleUnsettled();
      await redemptions.settleUnsettled();
      vi.useRealTimers();

      expect(ecpay.cancelRedemption).not.toHaveBeenCalled();
      const [replacement] = (await ticketRows()).filter(
        ({ type }) => type === 'replacement',
      );
      expect(await ticketRows()).toHaveLength(2);
      expect(await ticketOf('ann-paid-1')).toMatchObject({
        status: 'redeemed',
      });

      const again = await place([
        line('latte', { modifiers: OWN_CUP, prepaidQuantity: 1 }),
      ]);
      ecpay.redeem.mockClear();
      await serve(again.id);

      expect(ecpay.redeem).not.toHaveBeenCalled();
      expect(await ticketOf(replacement.id)).toMatchObject({
        status: 'redeemed',
      });
      expect(await rows(`select source from user_coupon`)).toEqual([
        { source: 'ownCup' },
      ]);
    });

    it('取消核銷被綠界拒絕時，以綠界上的狀態決定還券或補券', async () => {
      await giveTickets('ann');
      const { id } = await place([line('latte', { prepaidQuantity: 1 })]);
      await serve(id);
      await refundOrder(id);
      ecpay.cancelRedemption.mockRejectedValue(new EcpayRejectedError('拒絕'));
      statusAtEcpay('T-ann-1', 'unused');

      await redemptions.settleUnsettled();

      expect(await ticketRows()).toMatchObject([
        { reserved: false, status: 'unused', type: 'paid' },
      ]);
    });

    it('核銷送出後沒收到回覆就取消時，不會多還一張券', async () => {
      await giveTickets('ann');
      const { id } = await place([line('latte', { prepaidQuantity: 1 })]);
      ecpay.redeem.mockRejectedValueOnce(new Error('timeout'));
      await serve(id);
      await refundOrder(id);
      expect(await ticketOf('ann-paid-1')).toMatchObject({ reserved: true });

      await ageSettlements();
      await redemptions.settleUnsettled();

      expect(ecpay.cancelRedemption).toHaveBeenCalledOnce();
      expect(await ticketRows()).toMatchObject([
        { reserved: false, status: 'unused' },
      ]);
    });

    it('部分退款只還退掉的份數', async () => {
      await giveTickets('ann', { paid: 2 });
      const created = await place([
        line('latte', { prepaidQuantity: 2, quantity: 2 }),
        line('cake'),
      ]);
      await client.query(
        `update "order" set order_status = 'OrderProcessing', payment_method = 'Cash', payment_date = now() where id = $1`,
        [created.id],
      );
      const latte = created.items.find(
        ({ menuItemId }) => menuItemId === 'latte',
      )!;

      await refundOrder(created.id, [{ orderItemId: latte.id, quantity: 1 }]);

      expect(
        (await ticketRows()).filter(({ reserved }) => reserved),
      ).toHaveLength(1);

      await refundOrder(created.id, [{ orderItemId: latte.id, quantity: 1 }]);
      expect(
        (await ticketRows()).filter(({ reserved }) => reserved),
      ).toHaveLength(0);
    });
  });
});
