import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ECPAY_PAYMENT_ROUTES } from '../ecpay/ecpay-payment-routes.js';

import {
  MAX_PAYMENT_ATTEMPTS_PER_ORDER,
  OrdersService,
} from './orders.service.js';

describe('OrdersService.createPaymentAttempt', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: OrdersService;

  const attemptCount = async (orderId: string) =>
    (
      await client.query<{ count: number }>(
        'select count(*)::int as count from ecpay_payment_attempt where order_id = $1',
        [orderId],
      )
    ).rows[0].count;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrdersService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into ecpay_payment_merchant (merchant_id, encrypted_hash_key, encrypted_hash_iv) values ('2000132', '', '');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
         ('o1', '{"name":"客人"}', 'counter', '1', 'OrderPaymentDue', 'Jkopay', 'c1', 'org', 100, now()),
         ('o2', '{"name":"客人"}', 'counter', '2', 'OrderPaymentDue', 'Jkopay', 'c2', 'org', 100, now()),
         ('o3', '{"name":"客人"}', 'counter', '3', 'OrderPaymentDue', 'Jkopay', 'c3', 'org', 100, now());`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('同一張訂單的付款嘗試到上限後拒絕再建立', async () => {
    for (let i = 0; i < MAX_PAYMENT_ATTEMPTS_PER_ORDER; i++)
      await service.createPaymentAttempt('o1', 'aio', null, null);

    await expect(
      service.createPaymentAttempt('o1', 'aio', null, null),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'paymentAttemptsExhausted' },
    });
    expect(await attemptCount('o1')).toBe(MAX_PAYMENT_ATTEMPTS_PER_ORDER);

    await expect(
      service.createPaymentAttempt('o2', 'aio', null, null),
    ).resolves.toMatchObject({ confirmationNumber: 'c2' });
    expect(await attemptCount('o2')).toBe(1);
  });

  it('讀到訂單後才被付款通知改成已付款時，不建立付款嘗試', async () => {
    const findFirst = db.query.order.findFirst.bind(db.query.order);
    const spy = vi
      .spyOn(db.query.order, 'findFirst')
      .mockImplementationOnce((async (
        config: Parameters<typeof findFirst>[0],
      ) => {
        const found = await findFirst(config);
        await client.query(
          `update "order" set order_status = 'OrderProcessing' where id = 'o3'`,
        );
        return found;
      }) as unknown as typeof findFirst);

    await expect(
      service.createPaymentAttempt('o3', 'aio', null, null),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'notAwaitingPayment' },
    });
    expect(await attemptCount('o3')).toBe(0);
    spy.mockRestore();
  });

  describe('站內付', () => {
    const admin = { id: 'admin', role: 'admin', hasTwoFactorSession: true };

    beforeAll(async () => {
      await client.exec(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
           ('e1', '{"name":"客人","email":"amy@example.com"}', 'counter', '11', 'OrderPaymentDue', 'Credit', 'c11', 'org', 100, now()),
           ('e2', '{"name":"客人","email":"amy@example.com"}', 'counter', '12', 'OrderPaymentDue', 'Jkopay', 'c12', 'org', 100, now()),
           ('e3', '{"name":"客人","telephone":"+886223456789"}', 'counter', '13', 'OrderPaymentDue', 'TWQR', 'c13', 'org', 100, now());`,
      );
    });

    it('記下串接類型與收款特店', async () => {
      const { merchantTradeNo } = await service.createPaymentAttempt(
        'e1',
        'embedded',
        'https://example.com/back',
        '2000132',
      );
      const { merchantTradeNo: aioTradeNo } =
        await service.createPaymentAttempt('e2', 'aio', null, null);

      expect(
        (
          await client.query<{
            merchant_trade_no: string;
            integration: string;
            merchant_id: string | null;
          }>(
            `select merchant_trade_no, integration, merchant_id from ecpay_payment_attempt where order_id in ('e1', 'e2')`,
          )
        ).rows,
      ).toEqual(
        expect.arrayContaining([
          {
            merchant_trade_no: merchantTradeNo,
            integration: 'embedded',
            merchant_id: '2000132',
          },
          {
            merchant_trade_no: aioTradeNo,
            integration: 'aio',
            merchant_id: null,
          },
        ]),
      );
    });

    it.each([
      ['付款方式不走站內付', 'e2', 'embedded', 'embeddedPaymentUnavailable'],
      ['付款方式已改走站內付', 'e1', 'aio', 'paymentPageOutdated'],
      ['顧客沒有合格的信箱或手機', 'e3', 'embedded', 'paymentContactRequired'],
    ] as const)('%s時不建立付款嘗試', async (_, orderId, integration, code) => {
      const before = await attemptCount(orderId);

      await expect(
        service.createPaymentAttempt(orderId, integration, null, null),
      ).rejects.toMatchObject({ status: 400, response: { code } });
      expect(await attemptCount(orderId)).toBe(before);
    });

    it('Apple Pay 由 SDK 直接扣款，取得 Token 時就列入查證', async () => {
      await client.exec(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
           ('ap', '{"name":"客人","email":"amy@example.com"}', 'counter', '14', 'OrderPaymentDue', 'ApplePay', 'c14', 'org', 100, now()),
           ('cc', '{"name":"客人","email":"amy@example.com"}', 'counter', '15', 'OrderPaymentDue', 'Credit', 'c15', 'org', 100, now());`,
      );
      const route: { integration: string } = ECPAY_PAYMENT_ROUTES.ApplePay;
      const { integration } = route;
      route.integration = 'embedded';

      try {
        const { merchantTradeNo } = await service.createPaymentAttempt(
          'ap',
          'embedded',
          null,
          null,
        );
        await service.createPaymentAttempt('cc', 'embedded', null, null);

        await expect(
          service.findPaymentAttemptsToRecheck('ap'),
        ).resolves.toMatchObject([
          { merchantTradeNo, paymentRequestedAt: expect.any(Date) },
        ]);
        await expect(
          service.findPaymentAttemptsToRecheck('cc'),
        ).resolves.toEqual([]);
      } finally {
        route.integration = integration;
      }
    });

    it('建立交易前確認是可讀、仍待付款的站內付付款嘗試', async () => {
      const { merchantTradeNo } = await service.createPaymentAttempt(
        'e1',
        'embedded',
        null,
        null,
      );
      const { merchantTradeNo: aioTradeNo } =
        await service.createPaymentAttempt('e2', 'aio', null, null);

      const requestedAt = async () =>
        (
          await db
            .select({
              paymentRequestedAt: schema.ecpayPaymentAttempt.paymentRequestedAt,
            })
            .from(schema.ecpayPaymentAttempt)
            .where(
              eq(schema.ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
            )
        )[0].paymentRequestedAt;

      expect(await requestedAt()).toBeNull();
      await expect(
        service.startEmbeddedPayment(merchantTradeNo, null, null),
      ).rejects.toMatchObject({ status: 404 });
      expect(await requestedAt()).toBeNull();

      const stamped = await service.startEmbeddedPayment(
        merchantTradeNo,
        admin,
        null,
      );
      const first = await requestedAt();
      expect(first).toBeInstanceOf(Date);
      expect(stamped).toEqual(first);

      await expect(
        service.startEmbeddedPayment(merchantTradeNo, admin, null),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'embeddedPaymentAlreadyRequested' },
      });
      expect(await requestedAt()).toEqual(first);

      await service.releaseEmbeddedPaymentRequest(
        merchantTradeNo,
        new Date(first!.getTime() - 1000),
      );
      expect(await requestedAt()).toEqual(first);

      await service.releaseEmbeddedPaymentRequest(merchantTradeNo, first!);
      expect(await requestedAt()).toBeNull();

      const restamped = await service.startEmbeddedPayment(
        merchantTradeNo,
        admin,
        null,
      );
      expect(restamped).toEqual(await requestedAt());
      await expect(
        service.startEmbeddedPayment(merchantTradeNo, admin, null),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.startEmbeddedPayment(merchantTradeNo, null, null),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'orderNotFound' },
      });
      await expect(
        service.startEmbeddedPayment(aioTradeNo, admin, null),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'orderNotFound' },
      });
      await expect(
        service.startEmbeddedPayment('PAYUNKNOWN', admin, null),
      ).rejects.toMatchObject({ status: 404 });

      await client.query(
        `update "order" set order_status = 'OrderProcessing' where id = 'e1'`,
      );
      await expect(
        service.startEmbeddedPayment(merchantTradeNo, admin, null),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'notAwaitingPayment' },
      });
    });
  });

  it('對帳候選帶出每筆付款嘗試的串接類型與收款特店，新到舊排列', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
         ('r1', '{"name":"客人"}', 'counter', '21', 'OrderPaymentDue', 'Credit', 'c21', 'org', 100, now() - interval '2 hours');
       insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, merchant_id, created_at) values
         ('r1-aio', 'r1', 'aio', null, now() - interval '110 minutes'),
         ('r1-embedded', 'r1', 'embedded', '2000132', now() - interval '100 minutes');`,
    );

    const candidates = await service.findOrdersToReconcile(100);

    expect(candidates.find(({ id }) => id === 'r1')?.attempts).toEqual([
      {
        createdAt: expect.any(Date),
        failedAt: null,
        integration: 'embedded',
        merchantId: '2000132',
        merchantTradeNo: 'r1-embedded',
        paymentRequestedAt: null,
      },
      {
        createdAt: expect.any(Date),
        failedAt: null,
        integration: 'aio',
        merchantId: null,
        merchantTradeNo: 'r1-aio',
        paymentRequestedAt: null,
      },
    ]);
  });

  it('自取訂單在取餐前 15 分鐘過了付款期限才列入對帳', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at, pickup_time) values
         ('due', '{"name":"客人"}', 'pickup', '4', 'OrderPaymentDue', 'Credit', 'c4', 'org', 100, now() - interval '20 minutes', now() + interval '10 minutes'),
         ('not-due', '{"name":"客人"}', 'pickup', '5', 'OrderPaymentDue', 'Credit', 'c5', 'org', 100, now() - interval '20 minutes', now() + interval '20 minutes');`,
    );

    const ids = (await service.findOrdersToReconcile(100)).map(({ id }) => id);

    expect(ids).toContain('due');
    expect(ids).not.toContain('not-due');
  });

  it('現金單退回待付款後，十分鐘內不列入對帳；線上付款不因更新而延後', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at, updated_at) values
         ('cash-reverted', '{"name":"客人"}', 'counter', '71', 'OrderPaymentDue', 'Cash', 'c71', 'org', 100, now() - interval '2 hours', now() - interval '9 minutes'),
         ('cash-lapsed', '{"name":"客人"}', 'counter', '72', 'OrderPaymentDue', 'Cash', 'c72', 'org', 100, now() - interval '2 hours', now() - interval '11 minutes'),
         ('credit-updated', '{"name":"客人"}', 'counter', '73', 'OrderPaymentDue', 'Credit', 'c73', 'org', 100, now() - interval '2 hours', now());`,
    );

    const ids = (await service.findOrdersToReconcile(100)).map(({ id }) => id);

    expect(ids).toEqual(
      expect.arrayContaining(['cash-lapsed', 'credit-updated']),
    );
    expect(ids).not.toContain('cash-reverted');
  });

  it('對帳候選不帶已標記待退回的付款嘗試', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
         ('r2', '{"name":"客人"}', 'counter', '22', 'OrderPaymentDue', 'Credit', 'c22', 'org', 100, now() - interval '2 hours');
       insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, refund_status, refund_reason) values
         ('r2-mismatch', 'r2', 'aio', 'pending', 'amountMismatch'),
         ('r2-open', 'r2', 'aio', null, null);`,
    );

    const candidates = await service.findOrdersToReconcile(100);

    expect(
      candidates
        .find(({ id }) => id === 'r2')
        ?.attempts.map(({ merchantTradeNo }) => merchantTradeNo),
    ).toEqual(['r2-open']);
  });

  it('已取消的訂單在最後一次付款嘗試滿一天後列入對帳，排在待付款訂單之後', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at, payment_date, reconciled_at) values
         ('x-old', '{"name":"客人"}', 'counter', '61', 'OrderCancelled', 'Credit', 'c61', 'org', 100, now() - interval '26 hours', null, null),
         ('x-recent', '{"name":"客人"}', 'counter', '62', 'OrderCancelled', 'Credit', 'c62', 'org', 100, now() - interval '26 hours', null, null),
         ('x-expired', '{"name":"客人"}', 'counter', '63', 'OrderCancelled', 'Credit', 'c63', 'org', 100, now() - interval '9 days', null, null),
         ('x-checked', '{"name":"客人"}', 'counter', '64', 'OrderCancelled', 'Credit', 'c64', 'org', 100, now() - interval '26 hours', null, now()),
         ('x-refunding', '{"name":"客人"}', 'counter', '65', 'OrderCancelled', 'Credit', 'c65', 'org', 100, now() - interval '26 hours', null, null),
         ('x-unattempted', '{"name":"客人"}', 'counter', '66', 'OrderCancelled', 'Credit', 'c66', 'org', 100, now() - interval '26 hours', null, null),
         ('x-due', '{"name":"客人"}', 'counter', '67', 'OrderPaymentDue', 'Credit', 'c67', 'org', 100, now() - interval '2 hours', null, null);
       insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, refund_status, refund_reason, created_at) values
         ('x-old', 'x-old', 'aio', null, null, now() - interval '25 hours'),
         ('x-recent-1', 'x-recent', 'aio', null, null, now() - interval '25 hours'),
         ('x-recent-2', 'x-recent', 'aio', null, null, now() - interval '23 hours'),
         ('x-expired', 'x-expired', 'aio', null, null, now() - interval '8 days'),
         ('x-checked', 'x-checked', 'aio', null, null, now() - interval '25 hours'),
         ('x-refunding', 'x-refunding', 'aio', 'pending', 'cancelled', now() - interval '25 hours'),
         ('x-due', 'x-due', 'aio', null, null, now() - interval '2 hours');`,
    );
    const idsOf = async (limit: number) =>
      (await service.findOrdersToReconcile(limit))
        .map(({ id }) => id)
        .filter((id) => id.startsWith('x-'));

    expect(await idsOf(100)).toEqual(['x-due', 'x-old']);

    await service.markReconciled(['x-old']);

    expect(await idsOf(100)).toEqual(['x-due']);
  });

  it('重新付款前只帶出可能已扣款、尚未標記待退回的付款嘗試，新到舊排列', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
         ('p1', '{"name":"客人"}', 'counter', '41', 'OrderPaymentDue', 'Credit', 'c41', 'org', 100, now()),
         ('p2', '{"name":"客人"}', 'counter', '42', 'OrderProcessing', 'Credit', 'c42', 'org', 100, now());
       insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, payment_requested_at, refund_status, refund_reason, created_at) values
         ('p1-aio', 'p1', 'aio', null, null, null, now() - interval '9 minutes'),
         ('p1-token-only', 'p1', 'embedded', null, null, null, now() - interval '8 minutes'),
         ('p1-refunding', 'p1', 'aio', null, 'pending', 'duplicate', now() - interval '7 minutes'),
         ('p1-embedded', 'p1', 'embedded', now() - interval '6 minutes', null, null, now() - interval '6 minutes'),
         ('p2-aio', 'p2', 'aio', null, null, null, now());`,
    );

    await expect(
      service.findPaymentAttemptsToRecheck('p1'),
    ).resolves.toMatchObject([
      { integration: 'embedded', merchantTradeNo: 'p1-embedded' },
      { integration: 'aio', merchantTradeNo: 'p1-aio' },
    ]);
    await expect(service.findPaymentAttemptsToRecheck('p2')).resolves.toEqual(
      [],
    );
  });

  describe('收到款但訂單不能認列', () => {
    const paid = (merchantTradeNo: string, tradeNo: string) => ({
      MerchantTradeNo: merchantTradeNo,
      PaymentDate: '2026/12/22 12:00:00',
      PaymentTypeChargeFee: '3',
      RtnCode: '1',
      RtnMsg: '交易成功',
      TradeAmt: '100',
      TradeNo: tradeNo,
    });

    const attempt = async (merchantTradeNo: string) =>
      (
        await client.query<{
          paid_amount: string | null;
          refund_reason: string | null;
          refund_status: string | null;
          trade_no: string | null;
        }>(
          'select trade_no, paid_amount, refund_status, refund_reason from ecpay_payment_attempt where merchant_trade_no = $1',
          [merchantTradeNo],
        )
      ).rows[0];

    let paymentService: OrdersService;

    beforeAll(async () => {
      paymentService = new OrdersService(
        db as unknown as DrizzleDB,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { resetDailyLimits: vi.fn().mockResolvedValue(undefined) } as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await client.exec(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at, payment_date, merchant_trade_no, trade_no) values
           ('u1', '{"name":"客人"}', 'pickup', '31', 'OrderCancelled', 'Jkopay', 'c31', 'org', 100, now(), null, null, null),
           ('u2', '{"name":"客人"}', 'pickup', '32', 'OrderProcessing', 'Credit', 'c32', 'org', 100, now(), now(), 'u2-first', 't-first');
         insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, trade_no, refund_status, refund_reason) values
           ('u1-late', 'u1', 'aio', null, null, null),
           ('u2-first', 'u2', 'aio', 't-first', null, null),
           ('u2-second', 'u2', 'aio', null, null, null);`,
      );
    });

    it('取消後才付款：記下付款並標記待退回，同一通知重送不改原因', async () => {
      await expect(
        paymentService.recordPaymentResult(paid('u1-late', 't-late')),
      ).resolves.toBe('refundPending');
      await client.query(
        `update ecpay_payment_attempt set refund_status = 'manual' where merchant_trade_no = 'u1-late'`,
      );
      await expect(
        paymentService.recordPaymentResult(paid('u1-late', 't-late')),
      ).resolves.toBe('refundPending');

      expect(await attempt('u1-late')).toEqual({
        paid_amount: '100.00',
        refund_reason: 'cancelled',
        refund_status: 'manual',
        trade_no: 't-late',
      });
    });

    it('同一張訂單的第二筆付款標記待退回，已認列的那筆不動', async () => {
      await expect(
        paymentService.recordPaymentResult(paid('u2-second', 't-second')),
      ).resolves.toBe('refundPending');
      await expect(
        paymentService.recordPaymentResult(paid('u2-first', 't-first')),
      ).resolves.toBe('handled');

      expect(await attempt('u2-second')).toMatchObject({
        refund_reason: 'duplicate',
        refund_status: 'pending',
      });
      expect(await attempt('u2-first')).toMatchObject({
        refund_reason: null,
        refund_status: null,
      });
    });
  });
});
