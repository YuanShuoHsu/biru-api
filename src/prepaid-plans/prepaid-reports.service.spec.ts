import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { PrepaidPurchasesService } from './prepaid-purchases.service.js';
import { PrepaidReportsService } from './prepaid-reports.service.js';

describe('預購券的報表與會員查詢', () => {
  let client: PGlite;
  let purchases: PrepaidPurchasesService;
  let reports: PrepaidReportsService;

  const buy = async (
    id: string,
    {
      issued = true,
      paidAt = '2026-10-05',
      quantity = 3,
      sellerId = 'a',
      userId = 'ann' as string | null,
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, seller_id, customer, mode, order_number, confirmation_number, order_status, payment_method, payment_date, order_date, subtotal, user_id, prepaid_plan_id)
         values ($1, $2, '{"name":"客人"}', 'pickup', $1, 'NO-' || $1, 'OrderDelivered', 'Credit', $3, $3, $4, $5, 'plan')`,
      [id, sellerId, paidAt, quantity * 100, userId],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price) values ($1 || '-item', $1, 'plan', '拿鐵寄杯', $2, 100)`,
      [id, quantity],
    );
    await client.query(
      `insert into prepaid_purchase (order_id, gift_quantity, issued_at, issue_error) values ($1, 1, $2, $3)`,
      [id, issued ? paidAt : null, issued ? null : '綠界忙碌中'],
    );
    if (!issued) return;

    for (let index = 1; index <= quantity; index += 1)
      await client.query(
        `insert into prepaid_ticket (id, order_id, type, ticket_no) values ($1, $2, 'paid', $1)`,
        [`${id}-${index}`, id],
      );
    await client.query(
      `insert into prepaid_ticket (id, order_id, type) values ($1 || '-gift', $1, 'gift')`,
      [id],
    );
  };

  const redeem = async (
    ticketId: string,
    sellerId: string,
    redeemedAt: string | null,
  ) => {
    const orderId = `cup-${ticketId}`;
    await client.query(
      `insert into "order" (id, seller_id, customer, mode, order_number, confirmation_number, order_status, payment_method, subtotal)
         values ($1, $2, '{"name":"客人"}', 'counter', $1, 'NO-' || $1, 'OrderProcessing', 'Cash', 0)`,
      [orderId, sellerId],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, prepaid_unit_price) values ($1 || '-item', $1, 'latte', '拿鐵', 1, 0, 100)`,
      [orderId],
    );
    await client.query(
      `update prepaid_ticket set redemption_item_id = $2 || '-item', redeemed_at = $3, status = case when $3::timestamp is null then 'unused' else 'redeemed' end::prepaid_ticket_status where id = $1`,
      [ticketId, orderId, redeemedAt],
    );
  };

  const replace = (ticketId: string, createdAt: string) =>
    client.query(
      `insert into prepaid_ticket (id, order_id, type, replaces_ticket_id, created_at)
         select id || '-new', order_id, 'replacement', id, $2 from prepaid_ticket where id = $1`,
      [ticketId, createdAt],
    );

  const refund = async (
    orderId: string,
    ticketIds: string[],
    createdAt: string,
    status = 'settled',
  ) => {
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, items, created_at)
         values ('refund-' || $1, $1, $2, 'partial', 'ecpay', $3, $4, $5)`,
      [
        orderId,
        ticketIds.length * 100,
        status,
        JSON.stringify([
          { orderItemId: `${orderId}-item`, quantity: ticketIds.length },
        ]),
        createdAt,
      ],
    );
    await client.query(
      `update prepaid_ticket set refund_id = 'refund-' || $1, status = case when $3 = 'pending' then 'unused' else 'refunded' end::prepaid_ticket_status where id = any($2)`,
      [orderId, ticketIds, status],
    );
  };

  const rowOf = async (month: string, organizationId = 'a') =>
    (await reports.getReport(month)).rows.find(
      (row) => row.organizationId === organizationId,
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    purchases = new PrepaidPurchasesService(db);
    reports = new PrepaidReportsService(db);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('a', 'A 店', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('b', 'B 店', 'b', now(), 'TW', '桃園市', '大園區', '中正東路二段'),
         ('c', 'C 店', 'c', now(), 'TW', '桃園市', '大園區', '中正東路三段');
       insert into "user" (id, name, first_name, email) values ('ann', 'Ann', 'Ann', 'ann@example.com'), ('bob', 'Bob', 'Bob', 'bob@example.com');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, gift_quantity, unit_price) values ('plan', '{"zh-TW":"拿鐵寄杯"}', 'latte', 3, 1, 100);`,
    );
  }, 120_000);

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-15'), toFake: ['Date'] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await client.exec(
      `update prepaid_ticket set replaces_ticket_id = null; delete from prepaid_ticket; delete from prepaid_purchase; delete from refund; delete from order_item; delete from "order";`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  describe('報表', () => {
    it('銷售、兌換與退券各自歸到發生的月份，月底未兌換的面額跨月累計', async () => {
      await buy('buy');
      await redeem('buy-1', 'a', '2026-11-03');
      await refund('buy', ['buy-2'], '2026-12-01');

      expect(await rowOf('2026-10')).toMatchObject({
        soldQuantity: 3,
        soldAmount: 300,
        redeemedAmount: 0,
        refundedAmount: 0,
        outstandingQuantity: 3,
        outstandingAmount: 300,
      });
      expect(await rowOf('2026-11')).toMatchObject({
        soldAmount: 0,
        redeemedQuantity: 1,
        redeemedAmount: 100,
        outstandingAmount: 200,
      });
      expect(await rowOf('2026-12')).toMatchObject({
        redeemedAmount: 0,
        refundedQuantity: 1,
        refundedAmount: 100,
        outstandingQuantity: 1,
        outstandingAmount: 100,
      });
    });

    it('月份以台灣時間為界', async () => {
      await buy('buy', { paidAt: '2026-10-31 16:00:00' });

      expect((await rowOf('2026-10'))?.soldAmount).toBe(0);
      expect((await rowOf('2026-11'))?.soldAmount).toBe(300);
    });

    it('A 店賣、B 店兌換時，兩店的跨店金額互為正負', async () => {
      await buy('buy');
      await redeem('buy-1', 'b', '2026-10-06');
      await redeem('buy-gift', 'b', '2026-10-06');

      const { rows, total } = await reports.getReport('2026-10');

      expect(rows).toEqual([
        expect.objectContaining({
          organizationId: 'a',
          redeemedAmount: 100,
          redeemedAtOtherStoresAmount: 100,
          otherStoresRedeemedHereAmount: 0,
          crossStoreNetAmount: 100,
          giftRedeemedQuantity: 0,
        }),
        expect.objectContaining({
          organizationId: 'b',
          redeemedAmount: 0,
          redeemedAtOtherStoresAmount: 0,
          otherStoresRedeemedHereAmount: 100,
          crossStoreNetAmount: -100,
          giftRedeemedQuantity: 1,
          outstandingAmount: 0,
        }),
        expect.objectContaining({
          organizationId: 'c',
          crossStoreNetAmount: 0,
        }),
      ]);
      expect(total).toEqual({
        soldQuantity: 3,
        soldAmount: 300,
        redeemedQuantity: 1,
        redeemedAmount: 100,
        refundedQuantity: 0,
        refundedAmount: 0,
        outstandingQuantity: 2,
        outstandingAmount: 200,
        giftRedeemedQuantity: 1,
      });
    });

    it('核銷隔天才取消而補發的券，在取消當月扣回兌換，再用時重新計入', async () => {
      await buy('buy');
      await redeem('buy-1', 'a', '2026-10-31 10:00:00');
      await replace('buy-1', '2026-11-01 02:00:00');

      expect(await rowOf('2026-10')).toMatchObject({
        redeemedAmount: 100,
        outstandingAmount: 200,
      });
      expect(await rowOf('2026-11')).toMatchObject({
        redeemedAmount: -100,
        outstandingAmount: 300,
      });

      await redeem('buy-1-new', 'a', '2026-12-02');

      expect(await rowOf('2026-12')).toMatchObject({
        redeemedAmount: 100,
        outstandingAmount: 200,
      });
    });

    it('只被保留、結果未明的退款都還算未兌換；沒付款的購買不計', async () => {
      await buy('buy');
      await redeem('buy-1', 'a', null);
      await refund('buy', ['buy-2'], '2026-10-06', 'pending');
      await buy('unpaid');
      await client.exec(
        `update "order" set payment_date = null, order_status = 'OrderPaymentDue' where id = 'unpaid'`,
      );

      expect(await rowOf('2026-10')).toMatchObject({
        soldAmount: 300,
        outstandingAmount: 300,
      });
    });

    it('還沒開始的月份不能查', async () => {
      await expect(reports.getReport('2027-01')).rejects.toMatchObject({
        response: { code: 'reportMonthNotStarted' },
      });
    });
  });

  describe('會員查詢', () => {
    const idsOf = async (
      slug: string,
      query?: Parameters<PrepaidPurchasesService['findAll']>[1],
    ) =>
      (await purchases.findAll(slug, query)).data.map(({ orderId }) => orderId);

    it('列出張數，賣出的門市才能退', async () => {
      await buy('buy');
      await redeem('buy-1', 'a', '2026-10-06');
      await redeem('buy-2', 'b', null);

      const { data, total } = await purchases.findAll('a');

      expect(total).toBe(1);
      expect(data[0]).toMatchObject({
        orderId: 'buy',
        confirmationNumber: 'NO-buy',
        organizationName: 'A 店',
        userName: 'Ann',
        userEmail: 'ann@example.com',
        planName: { 'zh-TW': '拿鐵寄杯' },
        soldQuantity: 3,
        giftQuantity: 1,
        usableQuantity: 2,
        reservedQuantity: 1,
        purchasedAt: new Date('2026-10-05T00:00:00Z'),
        refundable: true,
      });
      expect((await purchases.findAll('b')).data).toMatchObject([
        { orderId: 'buy', refundable: false },
      ]);
    });

    it('沒有往來的門市看不到，也查不到明細', async () => {
      await buy('buy');

      expect(await idsOf('c')).toEqual([]);
      await expect(purchases.findTickets('c', 'buy')).rejects.toMatchObject({
        response: { code: 'orderNotFound' },
      });
    });

    it('付費的券都用完就不能退；發行不出來的可以整筆退', async () => {
      await buy('used', { quantity: 1 });
      await redeem('used-1', 'a', '2026-10-06');
      await buy('stuck', { issued: false, paidAt: '2026-10-07' });

      expect((await purchases.findAll('a')).data).toMatchObject([
        {
          orderId: 'stuck',
          issueError: '綠界忙碌中',
          issuedAt: null,
          refundable: true,
        },
        { orderId: 'used', refundable: false, usableQuantity: 1 },
      ]);
    });

    it('標出發券狀態，等待綠界發行與已改為退款的不能退', async () => {
      await buy('issued');
      for (const id of [
        'issuing',
        'requested',
        'failed',
        'refunding',
        'refunded',
      ])
        await buy(id, { issued: false });
      await client.exec(
        `update prepaid_purchase set issue_error = null where order_id = 'issuing';
         update prepaid_purchase set issue_requested_at = now() where order_id = 'requested';`,
      );
      await refund('refunding', [], '2026-12-01', 'pending');
      await refund('refunded', [], '2026-12-01');
      await client.exec(
        `update prepaid_purchase set refund_id = 'refund-' || order_id where order_id in ('refunding', 'refunded')`,
      );

      const { data } = await purchases.findAll('a');

      expect(
        Object.fromEntries(
          data.map(({ issueStatus, orderId, refundable }) => [
            orderId,
            [issueStatus, refundable],
          ]),
        ),
      ).toEqual({
        failed: ['failed', true],
        issued: ['issued', true],
        issuing: ['issuing', false],
        refunded: ['refunded', false],
        refunding: ['refunding', false],
        requested: ['issuing', false],
      });
      expect(
        await idsOf('a', {
          filterField: 'issueStatus',
          filterOperator: 'is',
          filterValue: 'issuing',
        }),
      ).toEqual(['requested', 'issuing']);
      expect(
        await idsOf('a', { quickFilterEnums: ['issueStatus:refunded'] }),
      ).toEqual(['refunded']);
    });

    it('可以用方案名稱篩選與搜尋', async () => {
      await buy('buy');

      for (const [name, ids] of [
        ['寄杯', ['buy']],
        ['餐券', []],
      ] as const) {
        expect(await idsOf('a', { quickFilterValue: name })).toEqual(ids);
        expect(
          await idsOf('a', {
            filterField: 'planName',
            filterOperator: 'contains',
            filterValue: name,
          }),
        ).toEqual(ids);
      }
    });

    it('可以搜尋、篩選與排序；會員帳號不在時仍列出', async () => {
      await buy('one');
      await buy('two', { paidAt: '2026-10-06', userId: 'bob' });
      await buy('gone', { paidAt: '2026-10-07', userId: null });
      await redeem('one-1', 'a', '2026-10-08');

      expect(await idsOf('a')).toEqual(['gone', 'two', 'one']);
      expect(await idsOf('a', { quickFilterValue: 'bob@' })).toEqual(['two']);
      expect(await idsOf('a', { quickFilterValue: 'NO-one' })).toEqual(['one']);
      expect(
        await idsOf('a', {
          filterField: 'usableQuantity',
          filterOperator: '<',
          filterValue: '4',
        }),
      ).toEqual(['one']);
      expect(
        await idsOf('a', { sortBy: 'userName', sortDirection: 'asc' }),
      ).toEqual(['one', 'two', 'gone']);
    });

    it('明細列出每張券在哪裡用掉、有沒有補發', async () => {
      await buy('buy');
      await redeem('buy-1', 'b', '2026-10-06');
      await replace('buy-1', '2026-10-07');
      await redeem('buy-2', 'a', null);

      const tickets = await purchases.findTickets('b', 'buy');

      expect(tickets.map(({ id }) => id)).toEqual([
        'buy-1',
        'buy-2',
        'buy-3',
        'buy-gift',
        'buy-1-new',
      ]);
      expect(tickets[0]).toMatchObject({
        isReplaced: true,
        isReserved: false,
        status: 'redeemed',
        redemption: {
          confirmationNumber: 'NO-cup-buy-1',
          organizationName: 'B 店',
          redeemedAt: new Date('2026-10-06T00:00:00Z'),
        },
      });
      expect(tickets[1]).toMatchObject({
        isReserved: true,
        redemption: { organizationName: 'A 店', redeemedAt: null },
      });
      expect(tickets[2]).toMatchObject({ isReplaced: false, redemption: null });
    });
  });
});
