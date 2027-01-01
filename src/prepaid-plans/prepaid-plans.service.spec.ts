import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { TicketOrder } from '../ecpay/services/ecpay-ticket.service.js';
import { EcpayRejectedError } from '../ecpay/utils/ecpay.js';
import { ORDER_FIRED_EVENT } from '../events/order-fired.event.js';
import { ORDER_PAID_EVENT } from '../events/order-paid.event.js';
import { OrdersService } from '../orders/orders.service.js';

import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidSettingsService } from './prepaid-settings.service.js';
import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';

const MINUTE_MS = 60 * 1000;

const dto = {
  customer: { email: 'guest@example.com', name: '客人' },
  invoice: { type: 'personal' as const },
};

const issued = (
  count: number,
  status: TicketOrder['tickets'][number]['status'] = 'unused',
): TicketOrder => ({
  status: 'issued',
  remark: null,
  escrowExpiredDate: '20280131',
  tickets: Array.from({ length: count }, (_, index) => ({
    ticketNo: `T${index + 1}`,
    writeOffNo: `W${index + 1}`,
    itemName: '拿鐵商品兌換券',
    price: 100,
    status,
  })),
});

const errorCode = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { getResponse: () => { code: string } }) =>
      error.getResponse().code,
  );

describe('預購券的方案、購買與發行', () => {
  let client: PGlite;
  let orders: OrdersService;
  let plans: PrepaidPlansService;
  let settings: PrepaidSettingsService;
  let tickets: PrepaidTicketIssueService;

  const events = new EventEmitter2();
  const onFired = vi.fn();
  const onPaid = vi.fn();
  const consume = vi.fn();
  const earnForOrder = vi.fn();
  const schedule = vi.fn();
  const ecpay = { isAvailable: true, issue: vi.fn(), findOrder: vi.fn() };

  const plan = {
    name: { 'zh-TW': '拿鐵寄杯 3 送 1' },
    catalogItemId: 'latte',
    paidQuantity: 3,
    giftQuantity: 1,
    unitPrice: 100,
  };

  const row = async <T>(query: string, params: unknown[] = []) =>
    (await client.query<T>(query, params)).rows[0];

  const purchaseOf = (orderId: string) =>
    row<{
      issue_error: string | null;
      issue_requested_at: Date | null;
      issued_at: Date | null;
    }>(`select * from prepaid_purchase where order_id = $1`, [orderId]);

  const ageRequest = (orderId: string, minutes: number) =>
    client.query(
      `update prepaid_purchase set issue_requested_at = issue_requested_at - make_interval(mins => $2) where order_id = $1`,
      [orderId, minutes],
    );

  const buy = async (idempotencyKey: string | null = null) => {
    const { id: planId } = await plans.create(plan);

    return plans.purchase(planId, dto, 'ann', 'zh-TW', idempotencyKey);
  };

  const pay = async (orderId: string, amount = 300) => {
    const merchantTradeNo = `PAY${orderId.slice(0, 8)}`;
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration) values ($1, $2, 'embedded')`,
      [merchantTradeNo, orderId],
    );

    return orders.recordPaymentResult({
      MerchantTradeNo: merchantTradeNo,
      PaymentDate: '2026/12/22 12:00:00',
      RtnCode: '1',
      RtnMsg: '交易成功',
      TradeAmt: String(amount),
      TradeNo: `t-${merchantTradeNo}`,
    });
  };

  const buyAndPay = async () => {
    const { id } = await buy();
    await pay(id);

    return id;
  };

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret';
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;

    orders = new OrdersService(
      db,
      {} as never,
      { consume } as never,
      {} as never,
      {} as never,
      events,
      { refresh: vi.fn(), resetDailyLimits: vi.fn(async () => 0) } as never,
      {} as never,
      { earnForOrder, expectedPoints: async () => new Map() } as never,
      { schedule } as never,
    );
    plans = new PrepaidPlansService(
      db,
      orders,
      (settings = new PrepaidSettingsService(db, ecpay as never)),
    );
    tickets = new PrepaidTicketIssueService(db, ecpay as never);
    events.on(ORDER_FIRED_EVENT, onFired);
    events.on(ORDER_PAID_EVENT, onPaid);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('empty', 'Empty', 'empty', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       update prepaid_setting set invoice_organization_id = 'org';
       insert into organization_operating_type (organization_id, operating_type) select id, 'direct' from organization;
       insert into "user" (id, name, first_name, email) values ('ann', 'Ann', 'Ann', 'ann@example.com'), ('bob', 'Bob', 'Bob', 'bob@example.com');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}'), ('empty-menu', 'empty', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}'), ('set', '{"zh-TW":"早午餐套餐"}');
       insert into catalog_item (id, name, owner_organization_id) values ('local', '{"zh-TW":"門市限定"}', 'org');
       insert into catalog_item (id, name, discontinued) values ('old', '{"zh-TW":"舊品"}', true);
       insert into catalog_item_combo_group (id, catalog_item_id, display_name) values ('drink', 'set', '{"zh-TW":"飲品"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte-row', 'menu', 'latte');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte-row', 120, now());`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    ecpay.isAvailable = true;
    ecpay.issue.mockReset().mockResolvedValue(undefined);
    ecpay.findOrder.mockReset();
    schedule.mockImplementation((_tx: unknown, rows: unknown[]) =>
      Promise.resolve(rows),
    );
    await client.exec(
      `delete from prepaid_ticket; delete from prepaid_purchase; delete from "order"; delete from prepaid_plan;
       update offer set availability = 'InStock';`,
    );
  });

  describe('方案', () => {
    it.each([
      ['local', 'catalogItemNotFound'],
      ['missing', 'catalogItemNotFound'],
      ['old', 'catalogItemDiscontinued'],
    ])('品項 %s 不能建立方案', async (catalogItemId, code) => {
      expect(await errorCode(plans.create({ ...plan, catalogItemId }))).toBe(
        code,
      );
    });

    it('套餐可以建立方案', async () => {
      await expect(
        plans.create({ ...plan, catalogItemId: 'set' }),
      ).resolves.toMatchObject({ catalogItem: { id: 'set' } });
    });

    it('只列出開放中、有門市還在賣的方案，並列出可兌換的門市', async () => {
      const { id } = await plans.create(plan);

      expect((await plans.findPublic()).data).toMatchObject([
        {
          id,
          catalogItem: { id: 'latte' },
          redemptionStores: [{ id: 'org', name: 'Biru', slug: 'biru' }],
          unitPrice: '100.00',
        },
      ]);

      await client.exec(`update offer set availability = 'Discontinued'`);
      expect((await plans.findPublic()).data).toEqual([]);

      await client.exec(`update offer set availability = 'InStock'`);
      await plans.update(id, { isActive: false });
      expect((await plans.findPublic()).data).toEqual([]);
    });

    it('品牌停止供應品項後不開放購買，方案列表標出停止供應', async () => {
      const { id } = await plans.create(plan);
      expect((await plans.findAll()).data).toMatchObject([
        { id, isActive: true, isCatalogItemDiscontinued: false },
      ]);

      await client.exec(
        `update catalog_item set discontinued = true where id = 'latte'`,
      );
      const { data } = await plans.findAll();
      const purchasable = await plans.findPublic();
      await client.exec(
        `update catalog_item set discontinued = false where id = 'latte'`,
      );

      expect(data).toMatchObject([
        { id, isActive: true, isCatalogItemDiscontinued: true },
      ]);
      expect(purchasable.data).toEqual([]);
    });

    it.each([
      [
        '尚未開幕',
        `update organization set coming_soon = true where id = 'org'`,
      ],
      ['歇業', `update organization set closed_at = now() where id = 'org'`],
      [
        '是加盟門市',
        `update organization_operating_type set operating_type = 'franchise' where organization_id = 'org'`,
      ],
    ])('唯一有賣的門市%s時不能買', async (_, change) => {
      const { id } = await plans.create(plan);
      await settings.update({ invoiceOrganizationId: 'empty' });
      await client.exec(change);
      try {
        expect((await plans.findAll()).data[0].redemptionStores).toEqual([]);
        expect((await plans.findPublic()).data).toEqual([]);
        expect(
          await errorCode(plans.purchase(id, dto, 'ann', 'zh-TW', null)),
        ).toBe('unavailable');
      } finally {
        await client.exec(
          `update organization set coming_soon = false, closed_at = null;
           update organization_operating_type set operating_type = 'direct';
           update prepaid_setting set invoice_organization_id = 'org';`,
        );
      }
    });

    it('沒有設定綠界票券金鑰時不能買', async () => {
      const { id } = await plans.create(plan);
      ecpay.isAvailable = false;

      expect((await plans.findPublic()).data).toEqual([]);
      expect(
        await errorCode(plans.purchase(id, dto, 'ann', 'zh-TW', null)),
      ).toBe('unavailable');
    });

    it('沒有設定發票門市，或該門市不是以品牌特店收款時不能賣', async () => {
      await plans.create(plan);
      const expectSelling = async (canSell: boolean) => {
        expect(await settings.get()).toMatchObject({ canSell });
        expect((await plans.findPublic()).total).toBe(canSell ? 1 : 0);
      };

      await expectSelling(true);
      await settings.update({ invoiceOrganizationId: null });
      await expectSelling(false);
      await settings.update({ invoiceOrganizationId: 'empty' });
      await expectSelling(true);

      await client.exec(
        `update organization_operating_type set operating_type = 'franchise' where organization_id = 'empty'`,
      );
      await expectSelling(false);
      expect(
        await errorCode(settings.update({ invoiceOrganizationId: 'empty' })),
      ).toBe('invoiceOrganizationInvalid');

      await client.exec(
        `update organization_operating_type set operating_type = 'direct'`,
      );
      await settings.update({ invoiceOrganizationId: 'org' });
    });

    it('有人買過就不能刪除', async () => {
      const { id } = await plans.create(plan);
      const unsold = await plans.create(plan);
      await plans.purchase(id, dto, 'ann', 'zh-TW', null);

      expect(await errorCode(plans.remove(id))).toBe('inUse');
      await expect(plans.remove(unsold.id)).resolves.toBeUndefined();
      expect(await errorCode(plans.remove(unsold.id))).toBe('notFound');
    });
  });

  describe('購買', () => {
    it('建立只含預購券、待信用卡付款的訂單，不動庫存', async () => {
      const created = await buy();

      expect(created).toMatchObject({
        items: [
          {
            menuItemName: '拿鐵寄杯 3 送 1',
            orderQuantity: 3,
            unitPrice: expect.stringMatching(/^100(\.00)?$/),
          },
        ],
        orderStatus: 'OrderPaymentDue',
        paymentIntegration: 'embedded',
        paymentMethod: 'Credit',
        total: '300.00',
      });
      expect(created.prepaidPlanId).toBeTruthy();
      expect(created.accessToken).toBeTruthy();
      expect(created.invoice).toMatchObject({ type: 'personal' });
      expect(consume).not.toHaveBeenCalled();
      expect(await plans.findMine('ann')).toEqual([]);
    });

    it('一次買多組時張數與金額依組數計算', async () => {
      const { id: planId } = await plans.create(plan);
      const created = await plans.purchase(
        planId,
        { ...dto, setQuantity: 2 },
        'ann',
        'zh-TW',
        null,
      );

      expect(created).toMatchObject({
        items: [{ orderQuantity: 6 }],
        total: '600.00',
      });
      expect(await purchaseOf(created.id)).toMatchObject({
        gift_quantity: 2,
        set_quantity: 2,
      });
    });

    it('一次最多買到綠界單筆發行上限的組數', async () => {
      const { id: planId, maxSetQuantity } = await plans.create(plan);
      const purchase = (setQuantity: number) =>
        plans.purchase(planId, { ...dto, setQuantity }, 'ann', 'zh-TW', null);

      expect(maxSetQuantity).toBe(33);
      expect(await errorCode(purchase(34))).toBe('setQuantityExceeded');
      await expect(purchase(33)).resolves.toMatchObject({ total: '9900.00' });
    });

    it('30 天內自行退款 3 次後不能再買', async () => {
      const id = await buyAndPay();
      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status, reason_code) select 'self-' || n, $1, 0, 'partial', 'ecpay', 'settled', 'customerSelfCancelled' from generate_series(1, 3) n`,
        [id],
      );

      expect(await errorCode(buy())).toBe('purchasePaused');
      expect(await plans.findPause('ann')).toEqual({
        pausedUntil: expect.any(Date),
      });
      await client.exec(
        `update refund set created_at = now() - interval '31 days' where id = 'self-1'`,
      );
      expect(await errorCode(buy())).toBeUndefined();
      expect(await plans.findPause('ann')).toEqual({ pausedUntil: null });
    });

    it('同一把鍵重送回傳同一張訂單', async () => {
      const { id: planId } = await plans.create(plan);
      const purchase = () => plans.purchase(planId, dto, 'ann', 'zh-TW', 'key');

      expect((await purchase()).id).toBe((await purchase()).id);
    });

    it.each([{ paidQuantity: 4 }, { giftQuantity: 2 }, { unitPrice: '90.00' }])(
      '方案與客人確認時看到的不同（%o）就不建立訂單',
      async (seen) => {
        const { id, giftQuantity, paidQuantity, unitPrice } =
          await plans.create(plan);
        const confirmed = { ...dto, giftQuantity, paidQuantity, unitPrice };
        const purchase = (body: typeof confirmed) =>
          plans.purchase(id, body, 'ann', 'zh-TW', null);

        expect(await errorCode(purchase({ ...confirmed, ...seen }))).toBe(
          'planChanged',
        );
        expect(await row(`select id from "order"`)).toBeUndefined();
        await expect(purchase(confirmed)).resolves.toMatchObject({
          total: '300.00',
        });
      },
    );

    it('訂單建立後方案才改，用同一把鍵重送仍回傳原訂單', async () => {
      const { id, giftQuantity, paidQuantity, unitPrice } =
        await plans.create(plan);
      const purchase = () =>
        plans.purchase(
          id,
          { ...dto, giftQuantity, paidQuantity, unitPrice },
          'ann',
          'zh-TW',
          'key',
        );
      const created = await purchase();
      await plans.update(id, { giftQuantity: 0, unitPrice: 120 });

      expect((await purchase()).id).toBe(created.id);
    });

    it('沒有電子郵件也沒有電話時不能建立', async () => {
      const { id } = await plans.create(plan);

      expect(
        await errorCode(
          plans.purchase(
            id,
            { ...dto, customer: { name: '客人' } },
            'ann',
            'zh-TW',
            null,
          ),
        ),
      ).toBe('paymentContactRequired');
    });

    it('付款後直接完成並入點，不排製作、不出現在看板', async () => {
      const id = await buyAndPay();

      expect(
        await row(`select order_status, fired_at from "order" where id = $1`, [
          id,
        ]),
      ).toEqual({ fired_at: null, order_status: 'OrderDelivered' });
      expect(earnForOrder).toHaveBeenCalledWith(expect.anything(), id);
      expect(schedule).not.toHaveBeenCalled();
      expect(consume).not.toHaveBeenCalled();
      expect(onFired).not.toHaveBeenCalled();
      expect(onPaid).toHaveBeenCalledWith({ orderId: id });
      expect(
        (await orders.listAdminBoard('biru')).flatMap(
          ({ orders: listed }) => listed,
        ),
      ).toEqual([]);
    });

    it('逾時取消後才付款成功時補回訂單，開發票的門市還沒開幕也一樣', async () => {
      const { id } = await buy();
      await client.exec(`update organization set coming_soon = true`);
      await client.query(
        `update "order" set order_status = 'OrderCancelled', payment_expired_at = now() where id = $1`,
        [id],
      );

      expect(await pay(id)).toBe('handled');
      expect(
        await row(`select order_status from "order" where id = $1`, [id]),
      ).toEqual({ order_status: 'OrderDelivered' });
      await client.exec(`update organization set coming_soon = false`);
    });

    it.each(['OrderPaymentDue', 'OrderProblem', 'OrderCancelled'])(
      '%s 的買家帳號已刪除時，才到的付款不發券，標記待退回',
      async (status) => {
        const { id } = await buy();
        await client.query(
          `update "order" set order_status = $2, payment_expired_at = now(), user_id = null where id = $1`,
          [id, status],
        );

        expect(await pay(id)).toBe('refundPending');
        await tickets.sync(id);

        expect(ecpay.issue).not.toHaveBeenCalled();
        expect(
          await row(
            `select refund_status, refund_reason from ecpay_payment_attempt where order_id = $1`,
            [id],
          ),
        ).toEqual({ refund_status: 'pending', refund_reason: 'cancelled' });
      },
    );

    it('付款金額不符時不發券，標記待退回', async () => {
      const { id } = await buy();

      expect(await pay(id, 200)).toBe('refundPending');
      await tickets.sync(id);

      expect(ecpay.issue).not.toHaveBeenCalled();
    });
  });

  describe('發行', () => {
    it('還沒付款的訂單不發行', async () => {
      const { id } = await buy();
      await tickets.sync(id);
      await tickets.syncUnissued();

      expect(ecpay.issue).not.toHaveBeenCalled();
    });

    it('付款後送出發行，查到結果才存付費的券與贈送的券', async () => {
      const id = await buyAndPay();
      await tickets.sync(id);

      expect(ecpay.issue).toHaveBeenCalledExactlyOnceWith(
        `PAY${id.slice(0, 8)}`,
        [{ count: 3, name: '拿鐵', price: 100 }],
      );
      expect(await plans.findMine('ann')).toMatchObject([
        {
          orderId: id,
          isNew: false,
          isRefundable: false,
          issuedAt: null,
          tickets: [],
        },
      ]);

      ecpay.findOrder.mockResolvedValueOnce({
        ...issued(0),
        status: 'processing',
      });
      await tickets.sync(id);
      expect((await purchaseOf(id)).issued_at).toBeNull();

      ecpay.findOrder.mockResolvedValue(issued(3));
      await tickets.sync(id);
      await tickets.sync(id);

      const [mine] = await plans.findMine('ann');
      expect(mine).toMatchObject({
        escrowExpiresOn: '2028-01-31',
        isRefundable: true,
        issuedAt: expect.any(Date),
      });
      expect(
        mine.tickets.map(({ status, ticketNo, type }) => [
          type,
          status,
          ticketNo,
        ]),
      ).toEqual(
        expect.arrayContaining([
          ['paid', 'unused', 'T1'],
          ['paid', 'unused', 'T2'],
          ['paid', 'unused', 'T3'],
          ['gift', 'unused', null],
        ]),
      );
      expect(mine.tickets).toHaveLength(4);
      expect(mine.isNew).toBe(true);
      expect(mine.tickets[0]).not.toHaveProperty('writeOffNo');
      expect(ecpay.issue).toHaveBeenCalledOnce();
      expect(await plans.findMine('bob')).toEqual([]);
    });

    it('買多組時每一組各有方案的付費與贈送張數', async () => {
      const { id: planId } = await plans.create(plan);
      const { id } = await plans.purchase(
        planId,
        { ...dto, setQuantity: 2 },
        'ann',
        'zh-TW',
        null,
      );
      await pay(id, 600);
      await tickets.sync(id);
      ecpay.findOrder.mockResolvedValue(issued(6));
      await tickets.sync(id);

      const [mine] = await plans.findMine('ann');
      expect(
        mine.tickets.map(({ setNumber, type }) => `${setNumber}-${type}`),
      ).toEqual([
        '1-paid',
        '1-paid',
        '1-paid',
        '1-gift',
        '2-paid',
        '2-paid',
        '2-paid',
        '2-gift',
      ]);
    });

    it('「我的預購券」帶可兌換的門市與訂單編號；被綠界拒絕或付款超過 1 小時還沒發行時標示延遲', async () => {
      const id = await buyAndPay();
      const setPurchase = async (paidMinutesAgo: number, rejected: boolean) => {
        await client.query(
          `update "order" set payment_date = now() - make_interval(mins => $2) where id = $1`,
          [id, paidMinutesAgo],
        );
        await client.query(
          `update prepaid_purchase set issue_requested_at = case when $2 then null else now() end, issue_error = case when $2 then '餘額不足' end where order_id = $1`,
          [id, rejected],
        );
        const [mine] = await plans.findMine('ann');

        return mine;
      };
      const { confirmation_number: confirmationNumber } = await row<{
        confirmation_number: string;
      }>(`select confirmation_number from "order" where id = $1`, [id]);

      expect(await setPurchase(5, false)).toMatchObject({
        confirmationNumber,
        isIssueOverdue: false,
        redemptionStores: [{ slug: 'biru' }],
      });
      expect(await setPurchase(5, true)).toMatchObject({
        isIssueOverdue: true,
      });
      expect(await setPurchase(61, false)).toMatchObject({
        isIssueOverdue: true,
      });

      ecpay.findOrder.mockResolvedValue(issued(3));
      await tickets.sync(id);
      expect((await plans.findMine('ann'))[0]).toMatchObject({
        isIssueOverdue: false,
      });
    });

    it('同時觸發兩次只送出一次發行', async () => {
      const id = await buyAndPay();
      ecpay.findOrder.mockResolvedValue({ ...issued(0), status: 'processing' });
      await Promise.all([tickets.sync(id), tickets.sync(id)]);

      expect(ecpay.issue).toHaveBeenCalledOnce();
    });

    it('綠界明確拒絕時記下原因，30 分鐘後重送', async () => {
      const id = await buyAndPay();
      ecpay.issue.mockRejectedValueOnce(new EcpayRejectedError('訂單不存在'));
      ecpay.findOrder.mockRejectedValueOnce(new EcpayRejectedError('查無訂單'));
      await tickets.sync(id);

      expect(await purchaseOf(id)).toMatchObject({
        issue_error: '訂單不存在',
        issue_requested_at: null,
      });

      await tickets.syncUnissued();
      expect(ecpay.issue).toHaveBeenCalledOnce();

      await client.query(
        `update prepaid_purchase set issue_checked_at = issue_checked_at - interval '31 minutes'`,
      );
      await tickets.syncUnissued();
      expect(ecpay.issue).toHaveBeenCalledTimes(2);
    });

    it('連線中斷時不知道綠界收到了沒，先查詢，查不到滿 10 分鐘才重送', async () => {
      const id = await buyAndPay();
      ecpay.issue.mockRejectedValueOnce(new Error('timeout'));
      await expect(tickets.sync(id)).rejects.toThrow('timeout');
      expect((await purchaseOf(id)).issue_requested_at).not.toBeNull();

      ecpay.findOrder.mockRejectedValue(new EcpayRejectedError('查無訂單'));
      await tickets.sync(id);
      expect((await purchaseOf(id)).issue_requested_at).not.toBeNull();
      expect(ecpay.issue).toHaveBeenCalledOnce();

      await ageRequest(id, 11);
      await tickets.sync(id);
      expect((await purchaseOf(id)).issue_requested_at).toBeNull();

      await tickets.sync(id);
      expect(ecpay.issue).toHaveBeenCalledTimes(2);
    });

    it('重送因訂單編號重複被拒絕時改查詢，已發行就存券', async () => {
      const id = await buyAndPay();
      ecpay.issue.mockRejectedValueOnce(new Error('timeout'));
      await expect(tickets.sync(id)).rejects.toThrow('timeout');
      await ageRequest(id, 11);
      ecpay.findOrder.mockRejectedValueOnce(new EcpayRejectedError('系統忙碌'));
      await tickets.sync(id);
      expect((await purchaseOf(id)).issue_requested_at).toBeNull();

      ecpay.issue.mockRejectedValueOnce(new EcpayRejectedError('訂單編號重複'));
      ecpay.findOrder.mockResolvedValueOnce(issued(3));
      await tickets.sync(id);

      expect((await purchaseOf(id)).issued_at).not.toBeNull();
    });

    it('重送被拒絕但綠界還在發行時，之後只查詢不再重送', async () => {
      const id = await buyAndPay();
      ecpay.issue.mockRejectedValueOnce(new EcpayRejectedError('訂單編號重複'));
      ecpay.findOrder.mockResolvedValueOnce({
        ...issued(0),
        status: 'processing',
      });
      await tickets.sync(id);
      expect((await purchaseOf(id)).issue_requested_at).not.toBeNull();

      ecpay.findOrder.mockResolvedValueOnce(issued(3));
      await tickets.sync(id);
      expect(ecpay.issue).toHaveBeenCalledOnce();
      expect((await purchaseOf(id)).issued_at).not.toBeNull();
    });

    it('發行的張數不對時不存券', async () => {
      const id = await buyAndPay();
      await tickets.sync(id);
      ecpay.findOrder.mockResolvedValue(issued(2));

      await expect(tickets.sync(id)).rejects.toThrow('expected 3 tickets');
      expect((await purchaseOf(id)).issued_at).toBeNull();
    });

    it('收到綠界通知時重新查詢並更新每張券的狀態', async () => {
      const id = await buyAndPay();
      await tickets.sync(id);
      ecpay.findOrder.mockResolvedValueOnce(issued(3));
      await tickets.sync(id);

      const changed = issued(3);
      changed.tickets[1].status = 'refunded';
      ecpay.findOrder.mockResolvedValueOnce(changed);

      expect(await tickets.syncByMerchantTradeNo(`PAY${id.slice(0, 8)}`)).toBe(
        true,
      );
      const { rows: statuses } = await client.query(
        `select ticket_no, status from prepaid_ticket where type = 'paid' order by ticket_no`,
      );
      expect(statuses).toEqual([
        { status: 'unused', ticket_no: 'T1' },
        { status: 'refunded', ticket_no: 'T2' },
        { status: 'unused', ticket_no: 'T3' },
      ]);
      expect(await tickets.syncByMerchantTradeNo('PAYunknown')).toBe(false);
    });

    it('排程每次把付款後還沒發行的訂單往下推進', async () => {
      const id = await buyAndPay();
      await tickets.syncUnissued();
      expect(ecpay.issue).toHaveBeenCalledOnce();

      ecpay.findOrder.mockResolvedValue(issued(3));
      vi.useFakeTimers({
        now: Date.now() + MINUTE_MS,
        toFake: ['Date'],
      });
      await tickets.syncUnissued();
      await tickets.syncUnissued();
      vi.useRealTimers();

      expect((await purchaseOf(id)).issued_at).not.toBeNull();
      expect(ecpay.findOrder).toHaveBeenCalledOnce();
    });
  });
});
