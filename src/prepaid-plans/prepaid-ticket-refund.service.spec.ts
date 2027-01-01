import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  createPaymentMerchants,
  TEST_INVOICE_CREDENTIALS,
  testInvoiceMerchants,
} from '../../test/ecpay-merchants.js';
import { createPGlite } from '../../test/pglite.js';
import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import { findSelfRefundPausedUntil } from '../ecpay/self-refunds.js';
import { SelfRefundAlertService } from '../ecpay/services/self-refund-alert.service.js';
import type { TicketOrder } from '../ecpay/services/ecpay-ticket.service.js';
import { EcpayRejectedError } from '../ecpay/utils/ecpay.js';
import { REFUND_SETTLED_EVENT } from '../events/refund-settled.event.js';

import { releasePrepaidTickets } from './prepaid-redemptions.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidSelfRefundService } from './prepaid-self-refund.service.js';
import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';

type TicketStatus = TicketOrder['tickets'][number]['status'];

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { getResponse: () => { code: string } }) =>
      error.getResponse().code,
  );

describe('預購券退券', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let orderRefunds: EcpayOrderRefundService;
  let refunds: PrepaidTicketRefundService;
  let selfRefunds: PrepaidSelfRefundService;
  let tickets: PrepaidTicketIssueService;
  let plans: PrepaidPlansService;

  const events = new EventEmitter2();
  const onSettled = vi.fn();
  const revokeForOrder = vi.fn();
  const sendSelfRefundAlert = vi.fn();
  const ecpay = {
    isAvailable: true,
    findOrder: vi.fn(),
    issue: vi.fn(),
    refund: vi.fn(),
  };
  const allowanceInvoice = vi.fn();
  const invalidInvoice = vi.fn();
  const doAction = { isAvailable: false, execute: vi.fn() };

  const pausedUntilOf = (userId: string) =>
    findSelfRefundPausedUntil(db, 'prepaid', eq(order.userId, userId));

  const rows = async <T>(query: string, params: unknown[] = []) =>
    (await client.query<T>(query, params)).rows;

  const statusOf = async () =>
    Object.fromEntries(
      (
        await rows<{ id: string; status: string }>(
          `select id, status from prepaid_ticket order by id`,
        )
      ).map(({ id, status }) => [id, status]),
    );

  const refundRows = () =>
    rows<{ amount: string; channel: string; scope: string; status: string }>(
      `select amount, channel, scope, status, invoice_action from refund order by amount desc`,
    );

  const orderStatus = async () =>
    (
      await rows<{ order_status: string }>(
        `select order_status from "order" where id = 'buy'`,
      )
    )[0].order_status;

  const buy = async ({
    escrowExpiresOn = '2099-01-01',
    issued = true,
  } = {}) => {
    await client.query(
      `insert into "order" (id, seller_id, customer, mode, order_number, order_status, payment_method, payment_date, subtotal, user_id, prepaid_plan_id, merchant_trade_no, trade_no)
         values ('buy', 'org', '{"name":"客人"}', 'pickup', 'P1', 'OrderDelivered', 'Credit', now(), 300, 'ann', 'plan', 'MTN', 'TN')`,
    );
    await client.exec(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, discount) values ('buy-item', 'buy', 'plan', '拿鐵寄杯', 3, 100, 0);
       insert into invoice (id, order_id, type, status, invoice_number, invoice_date) values ('inv', 'buy', 'personal', 'issued', 'AB12345678', now());`,
    );
    await client.query(
      `insert into prepaid_purchase (order_id, gift_quantity, issued_at, escrow_expires_on) values ('buy', 1, $1, $2)`,
      [issued ? new Date() : null, escrowExpiresOn],
    );
    if (issued)
      await client.exec(
        `insert into prepaid_ticket (id, order_id, type, ticket_no, write_off_no) values ('paid-1', 'buy', 'paid', 'T1', 'W1'), ('paid-2', 'buy', 'paid', 'T2', 'W2'), ('paid-3', 'buy', 'paid', 'T3', 'W3');
         insert into prepaid_ticket (id, order_id, type) values ('gift-1', 'buy', 'gift');`,
      );
  };

  const redeem = (id: string) =>
    client.query(
      `update prepaid_ticket set status = 'redeemed', redemption_item_id = 'cup-item', redeemed_at = now() where id = $1`,
      [id],
    );

  const reserve = (id: string) =>
    client.query(
      `update prepaid_ticket set redemption_item_id = 'cup-item' where id = $1`,
      [id],
    );

  const refund = (setNumbers?: number[]) =>
    refunds.refund('buy', {
      reasonCode: 'customerCancelled',
      setNumbers,
    });

  const buyTwoSets = async () => {
    await buy();
    await client.exec(
      `update "order" set subtotal = 600 where id = 'buy';
       update order_item set order_quantity = 6 where id = 'buy-item';
       update prepaid_purchase set set_quantity = 2, gift_quantity = 2 where order_id = 'buy';
       insert into prepaid_ticket (id, order_id, set_number, type, ticket_no, write_off_no) values ('paid-4', 'buy', 2, 'paid', 'T4', 'W4'), ('paid-5', 'buy', 2, 'paid', 'T5', 'W5'), ('paid-6', 'buy', 2, 'paid', 'T6', 'W6');
       insert into prepaid_ticket (id, order_id, set_number, type) values ('gift-2', 'buy', 2, 'gift');`,
    );
  };

  const statusAtEcpay = (statuses: Record<string, TicketStatus>) =>
    ecpay.findOrder.mockResolvedValue({
      status: 'issued',
      remark: null,
      escrowExpiredDate: null,
      tickets: Object.entries(statuses).map(([ticketNo, status]) => ({
        itemName: '',
        price: 100,
        status,
        ticketNo,
        writeOffNo: '',
      })),
    } satisfies TicketOrder);

  const age = (interval: string) =>
    client.query(
      `update prepaid_ticket set settle_checked_at = settle_checked_at - $1::interval, refund_requested_at = refund_requested_at - $1::interval`,
      [interval],
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    orderRefunds = new EcpayOrderRefundService(
      db,
      doAction as never,
      { invalidInvoice } as never,
      { allowanceInvoice } as never,
      { isAvailable: () => false } as never,
      {} as never,
      { revokeUnearnedSpendCoupons: () => Promise.resolve() } as never,
      { restoreAll: () => Promise.resolve(false) } as never,
      { revokeForOrder } as never,
      events,
      { t: (key: string) => key } as never,
      { refresh: () => Promise.resolve() } as never,
      createPaymentMerchants(db),
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );
    refunds = new PrepaidTicketRefundService(db, ecpay as never, orderRefunds);
    selfRefunds = new PrepaidSelfRefundService(
      db,
      refunds,
      new SelfRefundAlertService(db, { sendSelfRefundAlert } as never),
    );
    tickets = new PrepaidTicketIssueService(db, ecpay as never);
    plans = new PrepaidPlansService(db, {} as never, {} as never);
    events.on(REFUND_SETTLED_EVENT, onSettled);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路二段');
       insert into "user" (id, name, first_name, email) values ('ann', 'Ann', 'Ann', 'ann@example.com');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, gift_quantity, unit_price) values ('plan', '{"zh-TW":"拿鐵寄杯"}', 'latte', 3, 1, 100);`,
    );
  }, 120_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    ecpay.refund.mockReset().mockResolvedValue(undefined);
    ecpay.findOrder.mockReset();
    ecpay.issue.mockReset().mockResolvedValue(undefined);
    doAction.execute.mockReset();
    invalidInvoice.mockResolvedValue({});
    allowanceInvoice.mockResolvedValue({
      IA_Allow_No: 'ALLOW1',
      IA_Date: '2026-12-23 12:00:00',
      IA_Remain_Allowance_Amt: 0,
    });
    await client.exec(
      `insert into "order" (id, seller_id, customer, mode, order_number, order_status, payment_method, subtotal, user_id) values ('cup', 'org', '{"name":"客人"}', 'counter', 'C1', 'OrderProcessing', 'Credit', 0, 'ann');
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, prepaid_unit_price) values ('cup-item', 'cup', 'latte', '拿鐵', 2, 0, 100);`,
    );
  });

  afterEach(async () => {
    await client.exec(
      `update prepaid_ticket set replaces_ticket_id = null; delete from prepaid_ticket; delete from prepaid_purchase; delete from invoice_allowance; delete from refund; delete from invoice; delete from order_item; delete from "order";`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  it('都沒用過時全額退款、發票作廢，贈送的券失效', async () => {
    await buy();

    expect(await refunds.preview('buy')).toEqual({
      amount: 300,
      currency: 'TWD',
      manualAmount: 0,
      quantity: 3,
      reservedQuantity: 0,
      sets: [{ amount: 300, quantity: 3, setNumber: 1 }],
      voidedGiftQuantity: 1,
    });
    expect(await refund()).toMatchObject([
      { amount: '300.00', channel: 'ecpay', scope: 'full', status: 'settled' },
    ]);

    expect(ecpay.refund.mock.calls).toEqual([['T1'], ['T2'], ['T3']]);
    expect(await statusOf()).toEqual({
      'gift-1': 'invalid',
      'paid-1': 'refunded',
      'paid-2': 'refunded',
      'paid-3': 'refunded',
    });
    expect(await orderStatus()).toBe('OrderReturned');
    expect(invalidInvoice).toHaveBeenCalledTimes(1);
    expect(allowanceInvoice).not.toHaveBeenCalled();
    expect(doAction.execute).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('用過一部分時只退沒用的，依張數開折讓並按比例收回點數', async () => {
    await buy();
    await redeem('paid-1');

    expect(await refund()).toMatchObject([
      {
        amount: '200.00',
        invoiceAction: 'allowance',
        items: [{ amount: '200', quantity: 2, unitPrice: '100.00' }],
        scope: 'partial',
      },
    ]);
    expect(allowanceInvoice).toHaveBeenCalledWith(
      TEST_INVOICE_CREDENTIALS,
      expect.objectContaining({
        AllowanceAmount: 200,
        Items: [
          expect.objectContaining({
            ItemAmount: 200,
            ItemCount: 2,
            ItemPrice: 100,
          }),
        ],
      }),
    );
    expect(revokeForOrder.mock.calls[0][1]).toMatchObject({
      orderBecomesTerminal: false,
      refundedRatio: 2 / 3,
    });
    expect(await orderStatus()).toBe('OrderDelivered');
    expect(await statusOf()).toMatchObject({
      'gift-1': 'invalid',
      'paid-1': 'redeemed',
    });
  });

  describe('一次買多組', () => {
    it('只退其中一組時，其他組的付費券與贈送券照常可用', async () => {
      await buyTwoSets();
      await redeem('paid-1');

      expect(await refunds.preview('buy', [2])).toEqual({
        amount: 300,
        currency: 'TWD',
        manualAmount: 0,
        quantity: 3,
        reservedQuantity: 0,
        sets: [
          { amount: 200, quantity: 2, setNumber: 1 },
          { amount: 300, quantity: 3, setNumber: 2 },
        ],
        voidedGiftQuantity: 1,
      });
      expect(await refund([2])).toMatchObject([
        { amount: '300.00', invoiceAction: 'allowance', scope: 'partial' },
      ]);

      expect(ecpay.refund.mock.calls).toEqual([['T4'], ['T5'], ['T6']]);
      expect(await statusOf()).toEqual({
        'gift-1': 'unused',
        'gift-2': 'invalid',
        'paid-1': 'redeemed',
        'paid-2': 'unused',
        'paid-3': 'unused',
        'paid-4': 'refunded',
        'paid-5': 'refunded',
        'paid-6': 'refunded',
      });
      expect(await orderStatus()).toBe('OrderDelivered');
      expect(await errorOf(refund([2]))).toBe('nothingToRefund');
    });

    it('分次退完每一組後，整筆購買才算退掉', async () => {
      await buyTwoSets();
      await refund([1]);
      expect(await orderStatus()).toBe('OrderDelivered');

      expect(await refund([2])).toMatchObject([
        { amount: '300.00', scope: 'full' },
      ]);
      expect(await orderStatus()).toBe('OrderReturned');
    });

    it('整筆退時，付費券已用完的那一組仍保留贈送券', async () => {
      await buyTwoSets();
      for (const id of ['paid-1', 'paid-2', 'paid-3']) await redeem(id);

      expect(await refunds.preview('buy')).toMatchObject({
        amount: 300,
        voidedGiftQuantity: 1,
      });
      await refund();

      expect(await statusOf()).toMatchObject({
        'gift-1': 'unused',
        'gift-2': 'invalid',
      });
    });

    it('退券後才取消的訂單，只有退掉的那一組不還贈送券', async () => {
      await buyTwoSets();
      await reserve('gift-1');
      await reserve('gift-2');
      await refund([2]);

      await db.transaction((tx) => releasePrepaidTickets(tx, 'cup'));

      expect(await statusOf()).toMatchObject({
        'gift-1': 'unused',
        'gift-2': 'invalid',
      });
    });
  });

  it('進行中的訂單保留的券不退，取消後可以再退一次', async () => {
    await buy();
    await reserve('paid-1');

    expect(await refunds.preview('buy')).toMatchObject({
      amount: 200,
      reservedQuantity: 1,
    });
    await refund();
    expect(await errorOf(refund())).toBe('nothingToRefund');

    await db.transaction((tx) => releasePrepaidTickets(tx, 'cup'));
    expect(await refund()).toMatchObject([{ amount: '100.00', scope: 'full' }]);
    expect(await orderStatus()).toBe('OrderReturned');
  });

  it('退券後才取消的訂單，贈送的券不再還給客人', async () => {
    await buy();
    await reserve('gift-1');
    await refund();

    await db.transaction((tx) => releasePrepaidTickets(tx, 'cup'));

    expect(await statusOf()).toMatchObject({ 'gift-1': 'invalid' });
  });

  it('訂單只退部分份數時先還贈送的券', async () => {
    await buy();
    await redeem('paid-1');
    await redeem('gift-1');

    await db.transaction((tx) =>
      releasePrepaidTickets(tx, 'cup', new Map([['cup-item', 1]])),
    );

    expect(await statusOf()).toMatchObject({
      'gift-1': 'unused',
      'paid-1': 'redeemed',
    });
  });

  it('價金保管期已過時仍向綠界退券，款項由店家自行退', async () => {
    await buy({ escrowExpiresOn: '2026-01-01' });

    expect(await refunds.preview('buy')).toMatchObject({
      manualAmount: 300,
    });
    expect(await refund()).toMatchObject([
      { amount: '300.00', channel: 'manual' },
    ]);
    expect(ecpay.refund).toHaveBeenCalledTimes(3);
  });

  it('補發的券另列一筆由店家自行退，不送綠界', async () => {
    await buy();
    await redeem('paid-1');
    await client.exec(
      `insert into prepaid_ticket (id, order_id, type, replaces_ticket_id) values ('new-1', 'buy', 'replacement', 'paid-1')`,
    );

    expect(await refunds.preview('buy')).toMatchObject({
      amount: 300,
      currency: 'TWD',
      manualAmount: 100,
    });
    await refund();

    expect(await refundRows()).toMatchObject([
      { amount: '200.00', channel: 'ecpay', scope: 'partial' },
      { amount: '100.00', channel: 'manual', scope: 'full' },
    ]);
    expect(ecpay.refund.mock.calls).toEqual([['T2'], ['T3']]);
    expect(await statusOf()).toMatchObject({ 'new-1': 'refunded' });
  });

  it('綠界拒絕其中一張時，只退成功的張數，那張可以繼續用', async () => {
    await buy();
    ecpay.refund.mockImplementation((ticketNo: string) =>
      ticketNo === 'T2'
        ? Promise.reject(new EcpayRejectedError('不可退'))
        : Promise.resolve(),
    );
    statusAtEcpay({ T2: 'unused' });

    expect(await refund()).toMatchObject([
      { amount: '200.00', scope: 'partial' },
    ]);
    expect(
      await rows(
        `select status, refund_id, refund_requested_at from prepaid_ticket where id = 'paid-2'`,
      ),
    ).toEqual([
      { refund_id: null, refund_requested_at: null, status: 'unused' },
    ]);
  });

  it('綠界全部拒絕時不留下退款，券和贈送的券都還能用', async () => {
    await buy();
    ecpay.refund.mockRejectedValue(new EcpayRejectedError('不可退'));
    statusAtEcpay({ T1: 'unused', T2: 'unused', T3: 'unused' });

    expect(await errorOf(refund())).toBe('prepaidRefundRejected');
    expect(await refundRows()).toEqual([]);
    expect(
      await rows(
        `select id from prepaid_ticket where status <> 'unused' or refund_id is not null`,
      ),
    ).toEqual([]);
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('沒收到綠界回覆時先保留，重試查到已退才開折讓', async () => {
    await buy();
    ecpay.refund.mockRejectedValue(new Error('timeout'));

    expect(await refund()).toMatchObject([{ status: 'pending' }]);
    expect(invalidInvoice).not.toHaveBeenCalled();

    await refunds.processUnfinished();
    expect(ecpay.refund).toHaveBeenCalledTimes(3);

    await age('6 minutes');
    ecpay.refund.mockRejectedValue(new EcpayRejectedError('已退貨'));
    statusAtEcpay({ T1: 'refunded', T2: 'refunded', T3: 'refunded' });
    await refunds.processUnfinished();

    expect(await refundRows()).toMatchObject([
      { amount: '300.00', status: 'settled' },
    ]);
    expect(invalidInvoice).toHaveBeenCalledTimes(1);
  });

  it('重試被拒絕但綠界狀態還沒更新時繼續等，過兩天才當作沒退成', async () => {
    await buy();
    ecpay.refund.mockRejectedValue(new Error('timeout'));
    await refund();

    ecpay.refund.mockRejectedValue(new EcpayRejectedError('不可退'));
    statusAtEcpay({ T1: 'unused', T2: 'unused', T3: 'unused' });
    await age('6 minutes');
    await refunds.processUnfinished();
    expect(await refundRows()).toMatchObject([{ status: 'pending' }]);

    await age('2 days');
    await refunds.processUnfinished();
    expect(await refundRows()).toEqual([]);
    expect(await statusOf()).toMatchObject({
      'gift-1': 'unused',
      'paid-1': 'unused',
    });
  });

  it('退款補正不會用信用卡明細判斷退券有沒有成功', async () => {
    await buy();
    ecpay.refund.mockRejectedValue(new Error('timeout'));
    await refund();
    await client.exec(
      `update refund set created_at = now() - interval '1 day'`,
    );

    await orderRefunds.repairInterruptedRefunds();

    expect(await refundRows()).toMatchObject([{ status: 'pending' }]);
  });

  it('同時按兩次只退一次', async () => {
    await buy();

    const results = await Promise.all([errorOf(refund()), errorOf(refund())]);

    expect(results.filter(Boolean)).toEqual(['nothingToRefund']);
    expect(ecpay.refund).toHaveBeenCalledTimes(3);
    expect(await refundRows()).toHaveLength(1);
  });

  it('在綠界後台退的券也補登退款並開折讓', async () => {
    await buy();
    statusAtEcpay({ T1: 'refunded', T2: 'unused', T3: 'unused' });
    await tickets.sync('buy').catch(() => undefined);
    await client.exec(`update prepaid_purchase set issue_requested_at = now()`);
    await tickets.sync('buy');

    await refunds.processUnfinished();
    await refunds.processUnfinished();

    expect(ecpay.refund).not.toHaveBeenCalled();
    expect(await refundRows()).toMatchObject([
      { amount: '100.00', channel: 'ecpay', status: 'settled' },
    ]);
    expect(allowanceInvoice).toHaveBeenCalledTimes(1);
  });

  it('綠界的狀態還沒更新時，不會把剛退的券改回未使用', async () => {
    await buy();
    await client.exec(`update prepaid_purchase set issue_requested_at = now()`);
    await refund();
    statusAtEcpay({ T1: 'unused', T2: 'unused', T3: 'unused' });

    await tickets.sync('buy');

    expect(await statusOf()).toMatchObject({ 'paid-1': 'refunded' });
  });

  it('不是預購券的訂單查不到', async () => {
    await buy();

    expect(await errorOf(refunds.preview('cup'))).toBe('orderNotFound');
    expect(await errorOf(refunds.refund('cup', { reasonCode: 'other' }))).toBe(
      'orderNotFound',
    );
  });

  it('已發行的券不能走一般退款', async () => {
    await buy();

    expect(
      await errorOf(
        orderRefunds.refundOrder('biru', 'buy', { reasonCode: 'other' }),
      ),
    ).toBe('notRefundable');
  });

  describe('會員自己退', () => {
    const selfRefund = (setNumbers?: number[], userId = 'ann') =>
      selfRefunds.refund('buy', userId, { setNumbers });

    const addEarlierRefunds = async (quantity: number, createdAt: string) => {
      for (let index = 1; index <= quantity; index += 1)
        await client.query(
          `insert into refund (id, order_id, amount, scope, channel, status, reason_code, created_at) values ($1, 'buy', 0, 'partial', 'ecpay', 'settled', 'customerSelfCancelled', $2)`,
          [`earlier-${index}`, createdAt],
        );
    };

    it('只退選的那一組，記成客人自行退，款項退回信用卡', async () => {
      await buyTwoSets();

      expect(await selfRefund([2])).toEqual({ amount: 300, isPending: false });

      expect(
        await rows(
          `select amount, channel, operator_id, reason_code from refund`,
        ),
      ).toEqual([
        {
          amount: '300.00',
          channel: 'ecpay',
          operator_id: 'ann',
          reason_code: 'customerSelfCancelled',
        },
      ]);
      expect(await statusOf()).toMatchObject({
        'gift-1': 'unused',
        'gift-2': 'invalid',
        'paid-1': 'unused',
        'paid-4': 'refunded',
      });
      expect(allowanceInvoice).toHaveBeenCalledTimes(1);
    });

    it('別人買的券查不到也退不掉', async () => {
      await buy();

      expect(await errorOf(selfRefunds.preview('buy', 'bob'))).toBe(
        'orderNotFound',
      );
      expect(await errorOf(selfRefund(undefined, 'bob'))).toBe('orderNotFound');
      expect(ecpay.refund).not.toHaveBeenCalled();
    });

    it('同時按兩次只退一次', async () => {
      await buy();

      const results = await Promise.all([
        errorOf(selfRefund()),
        errorOf(selfRefund()),
      ]);

      expect(results.filter(Boolean)).toEqual(['nothingToRefund']);
      expect(ecpay.refund).toHaveBeenCalledTimes(3);
    });

    it('當天已退 3 次時擋下，隔天又能退；客服代退的不計', async () => {
      await buy();
      await addEarlierRefunds(3, new Date().toISOString());

      expect(await errorOf(selfRefund())).toBe('prepaidRefundLimitReached');
      expect(ecpay.refund).not.toHaveBeenCalled();
      expect(await statusOf()).toMatchObject({ 'paid-1': 'unused' });

      await client.exec(
        `update refund set reason_code = 'customerCancelled' where id = 'earlier-1'`,
      );
      expect(await selfRefund()).toMatchObject({ amount: 300 });
    });

    it('前一天退的不計入當天次數', async () => {
      await buy();
      await addEarlierRefunds(
        3,
        new Date(platformMidnight(Date.now()) - 1).toISOString(),
      );

      expect(await selfRefund()).toMatchObject({ amount: 300 });
    });

    it('30 天內退 3 次後暫停再買，直到第 3 近的那次滿 30 天', async () => {
      await buy();
      const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
      await addEarlierRefunds(3, daysAgo(31).toISOString());
      expect(await pausedUntilOf('ann')).toBeNull();

      await client.query(
        `update refund set created_at = case id when 'earlier-1' then $1::timestamp when 'earlier-2' then $2::timestamp else $3::timestamp end`,
        [20, 10, 1].map((days) => daysAgo(days).toISOString()),
      );
      const pausedUntil = await pausedUntilOf('ann');
      expect(Math.round((pausedUntil!.getTime() - Date.now()) / DAY_MS)).toBe(
        10,
      );
      expect(await pausedUntilOf('bob')).toBeNull();
      expect(await selfRefund()).toMatchObject({ amount: 300 });
    });

    it('全品牌當天第 10 次自行退款時通知平台管理員一次，同時退款也不會漏', async () => {
      await buyTwoSets();
      await client.exec(
        `insert into "user" (id, name, first_name, email, role) values ('boss', 'Boss', 'Boss', 'boss@example.com', 'admin');
         insert into "order" (id, seller_id, customer, mode, order_number, payment_method, subtotal, user_id, prepaid_plan_id) values ('boss-buy', 'org', '{"name":"客人"}', 'pickup', 'P2', 'Credit', 300, 'boss', 'plan');
         insert into prepaid_purchase (order_id, gift_quantity) values ('boss-buy', 1);`,
      );
      await addEarlierRefunds(9, new Date().toISOString());
      await client.exec(`update refund set order_id = 'boss-buy'`);

      await Promise.all([selfRefund([1]), selfRefund([2])]);
      await vi.waitFor(() =>
        expect(sendSelfRefundAlert).toHaveBeenCalledTimes(1),
      );
      expect(sendSelfRefundAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          customers: [
            {
              amount: 0,
              contact: 'boss@example.com',
              name: 'Boss',
              refunds: 9,
            },
            {
              amount: 600,
              contact: 'ann@example.com',
              name: 'Ann',
              refunds: 2,
            },
          ],
          kind: 'prepaid',
          recipient: { email: 'boss@example.com', lang: 'zh-TW' },
          total: 11,
        }),
      );
    });

    it('款項已撥給店家的券不能自己退', async () => {
      await buy({ escrowExpiresOn: '2020-01-01' });

      expect(await errorOf(selfRefund())).toBe('prepaidRefundManual');
      expect(await refundRows()).toEqual([]);
      expect(await statusOf()).toMatchObject({ 'paid-1': 'unused' });
    });

    it('綠界全部拒絕時請客人稍後再試，不露出綠界的原因', async () => {
      await buy();
      ecpay.refund.mockRejectedValue(new EcpayRejectedError('不可退'));
      statusAtEcpay({ T1: 'unused', T2: 'unused', T3: 'unused' });

      expect(await errorOf(selfRefund())).toBe('prepaidRefundFailed');
      expect(await refundRows()).toEqual([]);
    });

    it('綠界沒回應時回報還在確認', async () => {
      await buy();
      ecpay.refund.mockRejectedValue(new Error('timeout'));

      expect(await selfRefund()).toMatchObject({ isPending: true });
    });

    it('綠界發不出券時可以退整筆，不計入當天次數', async () => {
      await buy({ issued: false });
      await addEarlierRefunds(3, new Date().toISOString());
      await client.exec(`update prepaid_purchase set issue_error = '失敗'`);
      doAction.execute.mockResolvedValue({ RtnCode: '1', RtnMsg: '' });

      expect(await selfRefund()).toEqual({ amount: 300, isPending: false });
    });
  });

  describe('綠界發行不出券', () => {
    it('改為退刷整筆款項，之後不再送出發行', async () => {
      await buy({ issued: false });
      await client.exec(
        `update prepaid_purchase set issue_error = '發行失敗', issue_checked_at = now() - interval '1 hour'`,
      );
      doAction.execute.mockResolvedValue({ RtnCode: '1', RtnMsg: '' });

      expect(await refunds.preview('buy')).toMatchObject({
        amount: 300,
        quantity: 0,
      });
      expect(await plans.findMine('ann')).toMatchObject([
        { isRefundable: true },
      ]);
      expect(await refund()).toMatchObject([
        { amount: '300.00', channel: 'ecpay', scope: 'full' },
      ]);
      await tickets.sync('buy');
      await tickets.syncUnissued();

      expect(doAction.execute).toHaveBeenCalledTimes(1);
      expect(ecpay.refund).not.toHaveBeenCalled();
      expect(ecpay.issue).not.toHaveBeenCalled();
      expect(await orderStatus()).toBe('OrderReturned');
      expect(await plans.findMine('ann')).toEqual([]);
    });

    it('門市不能從一般退款退掉', async () => {
      await buy({ issued: false });
      await client.exec(`update prepaid_purchase set issue_error = '失敗'`);

      expect(
        await errorOf(
          orderRefunds.refundOrder('biru', 'buy', { reasonCode: 'other' }),
        ),
      ).toBe('notRefundable');
      expect(await refundRows()).toEqual([]);
    });

    it('退刷失敗時恢復發行', async () => {
      await buy({ issued: false });
      await client.exec(`update prepaid_purchase set issue_error = '失敗'`);
      doAction.execute.mockRejectedValue(new EcpayRejectedError('退刷失敗'));

      await expect(refund()).rejects.toThrow('退刷失敗');
      await tickets.sync('buy');

      expect(ecpay.issue).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['剛付款', null, null],
      ['已送出發行', 'now()', "'失敗'"],
    ])('%s時還不能退', async (_, requestedAt, error) => {
      await buy({ issued: false });
      await client.exec(
        `update prepaid_purchase set issue_requested_at = ${requestedAt}, issue_error = ${error}`,
      );

      expect(await errorOf(refunds.preview('buy'))).toBe(
        'prepaidTicketsIssuing',
      );
      expect(await errorOf(refund())).toBe('prepaidTicketsIssuing');
      expect(await refundRows()).toEqual([]);
    });
  });
});
