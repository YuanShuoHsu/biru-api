import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { OrdersService } from './orders.service.js';

describe('OrdersService.listOrders', () => {
  let client: PGlite;
  let service: OrdersService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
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
      { expectedPoints: () => Promise.resolve(new Map()) } as never,
      {} as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at, updated_at) values
         ('two', '{"email": "a@example.com"}', 'pickup', '2', 'OrderDelivered', 'Cash', 'org', 100, now(), now()),
         ('ten', '{"email": "b@example.com"}', 'pickup', '10', 'OrderDelivered', 'Cash', 'org', 100, now(), now()),
         ('one', '{"email": ""}', 'pickup', '1', 'OrderDelivered', 'Cash', 'org', 100, now(), now());`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it.each([
    ['asc', ['one', 'two', 'ten']],
    ['desc', ['ten', 'two', 'one']],
  ] as const)('依單號排序時照數值順序（%s）', async (sortDirection, ids) => {
    const { data } = await service.listOrders('biru', {
      sortBy: 'orderNumber',
      sortDirection,
    });

    expect(data.map(({ id }) => id)).toEqual(ids);
  });

  it.each([
    ['asc', ['two', 'ten', 'one']],
    ['desc', ['ten', 'two', 'one']],
  ] as const)(
    '依顧客 email 排序時沒填的排最後（%s）',
    async (sortDirection, ids) => {
      const { data } = await service.listOrders('biru', {
        sortBy: 'customerEmail',
        sortDirection,
      });

      expect(data.map(({ id }) => id)).toEqual(ids);
    },
  );

  it('帶上已確認退出的退款總額，不含結果未明的退款', async () => {
    await client.exec(
      `insert into refund (id, order_id, amount, scope, channel, status) values
         ('l1', 'two', 30, 'partial', 'manual', 'settled'),
         ('l2', 'two', 20, 'partial', 'ecpay', 'refunded'),
         ('l3', 'two', 10, 'partial', 'ecpay', 'pending')`,
    );

    const { data } = await service.listOrders('biru', {
      sortBy: 'orderNumber',
      sortDirection: 'asc',
    });

    expect(data.map(({ id, refundedAmount }) => [id, refundedAmount])).toEqual([
      ['one', '0.00'],
      ['two', '50.00'],
      ['ten', '0.00'],
    ]);
  });

  it('同時建立的訂單換頁時以 id 決定順序，不重複也不漏列', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('tie-org', 'Biru Tie', 'biru-tie', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at, updated_at) values
         ('c', '{}', 'pickup', '3', 'OrderDelivered', 'Cash', 'tie-org', 100, '2026-01-01 00:00:00', now()),
         ('b', '{}', 'pickup', '2', 'OrderDelivered', 'Cash', 'tie-org', 100, '2026-01-01 00:00:00', now()),
         ('a', '{}', 'pickup', '1', 'OrderDelivered', 'Cash', 'tie-org', 100, '2026-01-01 00:00:00', now());
       insert into "user" (id, name, first_name, email, lang) values ('member', 'Member', 'Member', 'member@example.com', 'zh-TW');
       update "order" set user_id = 'member' where seller_id = 'tie-org';`,
    );

    const ids: string[] = [];
    for (const offset of [0, 1, 2]) {
      const { data } = await service.listOrders('biru-tie', {
        limit: 1,
        offset,
      });
      ids.push(...data.map(({ id }) => id));
    }

    expect(ids).toEqual(['c', 'b', 'a']);

    const memberIds: string[] = [];
    for (const offset of [0, 1, 2]) {
      const { data } = await service.listUserOrders('member', {
        limit: 1,
        offset,
      });
      memberIds.push(...data.map(({ id }) => id));
    }

    expect(memberIds).toEqual(['c', 'b', 'a']);
  });

  it('會員訂單帶排定與實際開始製作的時間', async () => {
    await client.exec(
      `update "order" set order_status = 'OrderProcessing', pickup_time = '2026-01-02 10:00:00', fire_at = '2026-01-02 09:40:00' where id = 'a';
       update "order" set order_status = 'OrderProcessing', fire_at = '2026-01-01 00:00:00', fired_at = '2026-01-01 00:00:05' where id = 'b';`,
    );

    const { data } = await service.listUserOrders('member', {});

    expect(
      data.map(({ fireAt, firedAt, id }) => ({ fireAt, firedAt, id })),
    ).toEqual([
      { fireAt: null, firedAt: null, id: 'c' },
      {
        fireAt: new Date('2026-01-01T00:00:00Z'),
        firedAt: new Date('2026-01-01T00:00:05Z'),
        id: 'b',
      },
      { fireAt: new Date('2026-01-02T09:40:00Z'), firedAt: null, id: 'a' },
    ]);
  });

  it('會員訂單帶出付款的串接方式，現金為 null', async () => {
    await client.exec(
      `update "order" set payment_method = case id when 'a' then 'Credit' else 'Cash' end::order_payment_method`,
    );

    const { data } = await service.listUserOrders('member', {});

    expect(
      data.map(({ id, paymentIntegration }) => ({ id, paymentIntegration })),
    ).toEqual([
      { id: 'c', paymentIntegration: null },
      { id: 'b', paymentIntegration: null },
      { id: 'a', paymentIntegration: 'embedded' },
    ]);
  });

  it('會員訂單帶出無法計入而退回的付款，已認列的付款不列出', async () => {
    await client.exec(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, paid_amount, paid_at, refund_status, refund_reason, refunded_at) values
         ('recognized', 'a', 'aio', 100, '2026-01-01 00:00:00', null, null, null),
         ('second', 'a', 'aio', 100, '2026-01-01 00:02:00', 'failed', 'duplicate', null),
         ('first', 'a', 'aio', 120, '2026-01-01 00:01:00', 'refunded', 'amountMismatch', '2026-01-01 01:00:00');`,
    );

    const { data } = await service.listUserOrders('member', {});

    expect(
      data.map(({ id, returnedPayments }) => ({ id, returnedPayments })),
    ).toEqual([
      { id: 'c', returnedPayments: [] },
      { id: 'b', returnedPayments: [] },
      {
        id: 'a',
        returnedPayments: [
          {
            amount: '120.00',
            reason: 'amountMismatch',
            refundedAt: new Date('2026-01-01T01:00:00Z'),
          },
          { amount: '100.00', reason: 'duplicate', refundedAt: null },
        ],
      },
    ]);
  });

  it('會員訂單帶出已確認退款的總額，結果未明的退款不算', async () => {
    await client.exec(
      `insert into refund (id, order_id, amount, scope, channel, status) values
         ('r1', 'a', 30, 'partial', 'manual', 'refunded'),
         ('r2', 'a', 20.5, 'partial', 'manual', 'settled'),
         ('r3', 'a', 10, 'partial', 'ecpay', 'pending'),
         ('r4', 'b', 10, 'partial', 'ecpay', 'pending');`,
    );

    const { data } = await service.listUserOrders('member', {});

    expect(
      data.map(({ id, refundedAmount }) => ({ id, refundedAmount })),
    ).toEqual([
      { id: 'c', refundedAmount: '0.00' },
      { id: 'b', refundedAmount: '0.00' },
      { id: 'a', refundedAmount: '50.50' },
    ]);
  });

  it('綠界端已作廢而取消的列印工作帶出原因，其他已取消的不帶；有未結案的工作時以它為準', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('print-org', 'Biru Print', 'biru-print', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at, updated_at) values
         ('voided', '{}', 'pickup', '1', 'OrderDelivered', 'Cash', 'print-org', 100, now(), now()),
         ('cancelled', '{}', 'pickup', '2', 'OrderDelivered', 'Cash', 'print-org', 100, now(), now()),
         ('retried', '{}', 'pickup', '3', 'OrderDelivered', 'Cash', 'print-org', 100, now(), now()),
         ('unresolved', '{}', 'pickup', '4', 'OrderDelivered', 'Cash', 'print-org', 100, now(), now());
       insert into invoice (id, order_id, type, status) values
         ('voided', 'voided', 'personal', 'issued'),
         ('cancelled', 'cancelled', 'personal', 'issued'),
         ('retried', 'retried', 'personal', 'issued'),
         ('unresolved', 'unresolved', 'personal', 'issued');
       insert into invoice_print_job (id, invoice_id, organization_id, copy, status, error_code, created_at) values
         ('p1', 'voided', 'print-org', 'original', 'cancelled', 'INVOICE_VOIDED_AT_ECPAY', '2026-01-01 00:00:00'),
         ('p2', 'cancelled', 'print-org', 'original', 'cancelled', 'ECPAY_UNAVAILABLE', '2026-01-01 00:00:00'),
         ('p3', 'retried', 'print-org', 'original', 'cancelled', 'INVOICE_VOIDED_AT_ECPAY', '2026-01-01 00:00:00'),
         ('p4', 'retried', 'print-org', 'original', 'queued', null, '2026-01-01 00:01:00'),
         ('p5', 'unresolved', 'print-org', 'reprint', 'unknown', null, '2026-01-01 00:00:00'),
         ('p6', 'unresolved', 'print-org', 'original', 'cancelled', 'INVOICE_VOIDED_AT_ECPAY', '2026-01-01 00:01:00');`,
    );

    const { data } = await service.listOrders('biru-print', {
      sortBy: 'orderNumber',
      sortDirection: 'asc',
    });

    expect(data.map(({ invoice }) => invoice?.printJob ?? null)).toEqual([
      expect.objectContaining({
        errorCode: 'INVOICE_VOIDED_AT_ECPAY',
        status: 'cancelled',
      }),
      null,
      expect.objectContaining({ errorCode: null, status: 'queued' }),
      expect.objectContaining({ errorCode: null, status: 'unknown' }),
    ]);
  });
});
