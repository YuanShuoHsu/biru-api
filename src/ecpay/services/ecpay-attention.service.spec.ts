import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayAttentionService } from './ecpay-attention.service.js';

const ORG = 'org';

describe('EcpayAttentionService 逾時未開的發票', () => {
  let client: PGlite;
  let service: EcpayAttentionService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayAttentionService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate invoice, "order", organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    for (const [id, orderStatus, invoiceStatus] of [
      ['paid', 'OrderProcessing', 'pending'],
      ['problem', 'OrderProblem', 'pending'],
      ['refunded', 'OrderReturned', 'pending'],
      ['refunded-issuing', 'OrderReturned', 'issuing'],
      ['cancelled-issued', 'OrderCancelled', 'issued'],
      ['cancelled-voided', 'OrderCancelled', 'voided'],
      ['cancelled-pending', 'OrderCancelled', 'pending'],
      ['cancelled-issuing', 'OrderCancelled', 'issuing'],
      ['refunded-issued', 'OrderReturned', 'issued'],
      ['problem-issuing', 'OrderProblem', 'issuing'],
    ]) {
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status, reconciled_at)
         values ($1, '{"name":"客人"}', 'dineIn', $1, 'Credit', $2, 100, now(), $3, now())`,
        [id, ORG, orderStatus],
      );
      await client.query(
        `insert into invoice (id, order_id, type, email, status, created_at, updated_at)
         values ($1, $1, 'personal', 'a@example.com', $2, now() - interval '2 hours', now() - interval '2 hours')`,
        [id, invoiceStatus],
      );
    }
  });

  it('付款失敗與已全額退款的訂單留著付款時間，待開發票也不列為逾時；開立中的照列', async () => {
    const items = await service.findByOrganization('biru');

    expect(
      items
        .filter(({ type }) => type.startsWith('invoice'))
        .map(({ orderId, type }) => `${orderId}:${type}`)
        .sort(),
    ).toEqual([
      'cancelled-issued:invoiceNotVoided',
      'cancelled-issuing:invoiceStuck',
      'paid:invoiceOverdue',
      'problem-issuing:invoiceStuck',
      'refunded-issuing:invoiceStuck',
    ]);
  });

  it('缺電子郵件和電話而停止重試的發票，列出時說明要補資料', async () => {
    await client.exec(
      `update invoice set email = null where id in ('paid', 'problem-issuing')`,
    );

    const items = await service.findByOrganization('biru');

    expect(
      items
        .filter(({ orderId }) => ['paid', 'problem-issuing'].includes(orderId!))
        .map(({ detail, orderId }) => [orderId, detail])
        .sort(),
    ).toEqual([
      ['paid', '訂單沒有電子郵件和電話，補上其中一項後會自動開立'],
      ['problem-issuing', null],
    ]);
  });

  it('現金單退回待付款再取消後付款時間已清空，已開立與開立中的發票仍列出', async () => {
    await client.exec(
      `update "order" set payment_date = null where order_status = 'OrderCancelled'`,
    );

    const items = await service.findByOrganization('biru');

    expect(
      items
        .filter(({ orderId }) => orderId?.startsWith('cancelled'))
        .map(({ orderId, type }) => `${orderId}:${type}`)
        .sort(),
    ).toEqual([
      'cancelled-issued:invoiceNotVoided',
      'cancelled-issuing:invoiceStuck',
    ]);
  });

  it('全額退款時還沒開票的不列為發票處理失敗；其餘重試用盡的照列', async () => {
    for (const orderId of ['refunded', 'refunded-issuing', 'paid'])
      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status, reason_code, invoice_action, invoice_error, created_at)
         values ($1, $1, 100, 'full', 'manual', 'settled', 'other', 'failed', '發票尚未開立', now() - interval '1 day')`,
        [orderId],
      );

    const items = await service.findByOrganization('biru');

    expect(
      items
        .filter(({ type }) => type === 'invoiceSettlementFailed')
        .map(({ orderId }) => orderId)
        .sort(),
    ).toEqual(['paid', 'refunded-issuing']);
  });

  it('還在自動重試的發票處理失敗，約一天沒補正成功才列出', async () => {
    for (const [orderId, attempts] of [
      ['paid', 7],
      ['refunded-issuing', 8],
    ])
      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status, reason_code, invoice_action, invoice_error, invoice_attempts, invoice_retry_at, created_at)
         values ($1, $1, 100, 'full', 'manual', 'settled', 'other', 'failed', '綠界拒絕', $2, now() + interval '1 day', now() - interval '1 day')`,
        [orderId, attempts],
      );

    const items = await service.findByOrganization('biru');

    expect(
      items
        .filter(({ type }) => type === 'invoiceSettlementFailed')
        .map(({ orderId }) => orderId),
    ).toEqual(['refunded-issuing']);
  });

  it('門市不存在時回 404 並帶 organizationNotFound', async () => {
    await expect(service.findByOrganization('missing')).rejects.toMatchObject({
      status: 404,
      response: { code: 'organizationNotFound' },
    });
  });
});

describe('EcpayAttentionService 已收款未認列', () => {
  let client: PGlite;
  let service: EcpayAttentionService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayAttentionService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate "order", organization cascade');
    for (const [id, slug] of [
      [ORG, 'biru'],
      ['other', 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    for (const [id, sellerId, paymentMethod] of [
      ['o1', ORG, 'Jkopay'],
      ['o2', 'other', 'Credit'],
    ])
      await client.query(
        `insert into "order" (id, customer, mode, order_number, confirmation_number, payment_method, seller_id, subtotal, payment_date, trade_no, order_status, reconciled_at)
         values ($1, '{"name":"客人"}', 'pickup', $1, $1, $3, $2, 100, now(), 't-recognized', 'OrderProcessing', now())`,
        [id, sellerId, paymentMethod],
      );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, trade_no, paid_amount, paid_at, refund_status, refund_reason, refund_error) values
       ('manual', 'o1', 'aio', 't-manual', 100, now() - interval '1 minute', 'manual', 'duplicate', null),
       ('failed', 'o1', 'aio', 't-failed', 100, now() - interval '2 minutes', 'failed', 'cancelled', '已關帳無法退刷'),
       ('pending-new', 'o1', 'aio', 't-new', 100, now() - interval '5 minutes', 'pending', 'duplicate', null),
       ('pending-old', 'o1', 'aio', 't-old', 100, now() - interval '2 hours', 'pending', 'amountMismatch', null),
       ('refunded', 'o1', 'aio', 't-refunded', 100, now() - interval '2 hours', 'refunded', 'duplicate', null),
       ('recognized', 'o1', 'aio', 't-recognized', 100, now() - interval '2 hours', null, null, null),
       ('other-org', 'o2', 'aio', 't-other', 100, now() - interval '2 hours', 'manual', 'duplicate', null)`,
    );
  });

  it('列出需手動退、綠界拒絕與逾時仍待退回的付款，不列已退回、已認列與其他門市的', async () => {
    const items = await service.findByOrganization('biru');

    expect(
      items
        .filter(({ type }) => type === 'unmatchedPayment')
        .map(({ unmatchedPayment }) => unmatchedPayment?.merchantTradeNo),
    ).toEqual(['manual', 'failed', 'pending-old']);
  });

  it('帶出交易編號、實付金額、付款方式、退回狀態與原因', async () => {
    const items = await service.findByOrganization('biru');

    expect(
      items.find(
        ({ unmatchedPayment }) =>
          unmatchedPayment?.merchantTradeNo === 'failed',
      ),
    ).toEqual({
      confirmationNumber: 'o1',
      detail: '已關帳無法退刷',
      occurredAt: expect.any(Date),
      orderId: 'o1',
      orderNumber: 'o1',
      type: 'unmatchedPayment',
      unmatchedPayment: {
        amount: '100.00',
        currency: 'TWD',
        merchantTradeNo: 'failed',
        paymentMethod: 'Jkopay',
        recognizedTradeNo: 't-recognized',
        refundReason: 'cancelled',
        refundStatus: 'failed',
        tradeNo: 't-failed',
      },
    });
  });

  it('訂單沒有認列任何付款時不帶已認列的交易編號', async () => {
    await client.query(
      `update "order" set payment_date = null, order_status = 'OrderCancelled'`,
    );

    const items = await service.findByOrganization('biru');

    expect(
      items.map(({ unmatchedPayment }) => unmatchedPayment?.recognizedTradeNo),
    ).toEqual([null, null, null]);
  });
});

describe('EcpayAttentionService 列印結果不明的發票', () => {
  let client: PGlite;
  let service: EcpayAttentionService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayAttentionService(db as unknown as DrizzleDB);

    for (const [id, slug] of [
      [ORG, 'biru'],
      ['other', 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    for (const [id, sellerId, invoiceStatus, printStatus, updatedAgo] of [
      ['lost', ORG, 'issued', 'unknown', '1 day'],
      ['just-printed', ORG, 'issued', 'unknown', '1 minute'],
      ['printed', ORG, 'issued', 'printed', '1 day'],
      ['queued', ORG, 'issued', 'queued', '1 day'],
      ['voided', ORG, 'voided', 'unknown', '1 day'],
      ['other-org', 'other', 'issued', 'unknown', '1 day'],
    ]) {
      await client.query(
        `insert into "order" (id, customer, mode, order_number, confirmation_number, payment_method, seller_id, subtotal, payment_date, order_status, reconciled_at)
         values ($1, '{"name":"客人"}', 'pickup', '7', $1, 'Credit', $2, 100, now(), 'OrderDelivered', now())`,
        [id, sellerId],
      );
      await client.query(
        `insert into invoice (id, order_id, type, email, status) values ($1, $1, 'personal', 'a@example.com', $2)`,
        [id, invoiceStatus],
      );
      await client.query(
        `insert into invoice_print_job (id, invoice_id, organization_id, copy, status, updated_at)
         values ($1, $1, $2, 'original', $3, now() - $4::interval)`,
        [id, sellerId, printStatus, updatedAgo],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只列出本店逾時仍沒確認的，不列剛送出、已印出、排隊中與已作廢的', async () => {
    expect(await service.findByOrganization('biru')).toEqual([
      {
        confirmationNumber: 'lost',
        detail: null,
        occurredAt: expect.any(Date),
        orderId: 'lost',
        orderNumber: '7',
        type: 'invoicePrintUnknown',
      },
    ]);
  });
});

describe('EcpayAttentionService 付了錢還沒發行的預購券', () => {
  let client: PGlite;
  let service: EcpayAttentionService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayAttentionService(db as unknown as DrizzleDB);

    for (const [id, slug] of [
      [ORG, 'biru'],
      ['other', 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    for (const [id, sellerId, orderStatus, paidAgo, issue] of [
      ['rejected', ORG, 'OrderDelivered', '5 minutes', 'rejected'],
      ['stuck', ORG, 'OrderDelivered', '2 hours', 'requested'],
      ['just-paid', ORG, 'OrderDelivered', '5 minutes', 'requested'],
      ['unpaid', ORG, 'OrderPaymentDue', null, 'requested'],
      ['issued', ORG, 'OrderDelivered', '2 hours', 'issued'],
      ['refunded', ORG, 'OrderReturned', '2 hours', 'rejected'],
      ['refunding', ORG, 'OrderDelivered', '2 hours', 'refunding'],
      ['other-org', 'other', 'OrderDelivered', '2 hours', 'rejected'],
    ]) {
      await client.query(
        `insert into "order" (id, customer, mode, order_number, confirmation_number, payment_method, seller_id, subtotal, payment_date, order_status, reconciled_at)
         values ($1, '{"name":"客人"}', 'pickup', '7', $1, 'Credit', $2, 100, now() - $3::interval, $4, now())`,
        [id, sellerId, paidAgo, orderStatus],
      );
      if (issue === 'refunding')
        await client.query(
          `insert into refund (id, order_id, amount, scope, channel, status, reason_code, invoice_action)
           values ($1, $1, 100, 'full', 'ecpay', 'pending', 'other', 'none')`,
          [id],
        );
      await client.query(
        `insert into prepaid_purchase (order_id, gift_quantity, issue_requested_at, issue_error, issued_at, refund_id)
         values ($1, 0, case when $2 = 'requested' then now() end, case when $2 in ('rejected', 'refunding') then '餘額不足' end, case when $2 = 'issued' then now() end, case when $2 = 'refunding' then $1 end)`,
        [id, issue],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只列出本店被綠界拒絕或超過 1 小時的，不列剛付款、未付款、已發行、已退款與退款中的', async () => {
    const items = await service.findByOrganization('biru');

    expect(items.filter(({ type }) => type === 'prepaidNotIssued')).toEqual(
      [
        ['rejected', '餘額不足'],
        ['stuck', null],
      ].map(([id, detail]) => ({
        confirmationNumber: id,
        detail,
        occurredAt: expect.any(Date),
        orderId: id,
        orderNumber: '7',
        type: 'prepaidNotIssued',
      })),
    );
  });
});
