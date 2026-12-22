import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayCallbackLogService } from './ecpay-callback-log.service.js';

describe('EcpayCallbackLogService.findByOrder', () => {
  let client: PGlite;
  let service: EcpayCallbackLogService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayCallbackLogService(db as unknown as DrizzleDB);

    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    for (const id of ['o1', 'o2'])
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
         values ($1, '{"name":"客人"}', 'pickup', $1, 'Credit', 'org', 100, 'OrderProcessing')`,
        [id],
      );
    await client.query(
      `insert into "user" (id, name, first_name, email, lang) values ('owner', '店長', '店長', 'owner@example.com', 'zh-TW')`,
    );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, refund_status, refund_error, refunded_at, refund_operator_id) values
       ('recognized', 'o1', 'aio', null, null, null, null),
       ('duplicate', 'o1', 'aio', 'failed', '已關帳無法退刷', null, null),
       ('closed', 'o1', 'aio', 'refunded', null, '2026-12-22 08:00:00', 'owner'),
       ('other', 'o2', 'aio', null, null, null, null)`,
    );
    await client.query(
      `insert into ecpay_callback_log (id, endpoint, merchant_trade_no, raw_body, mac_valid, handled, created_at) values
       ('l0', 'return', 'closed', '{}', true, true, now() - interval '3 minutes'),
       ('l1', 'return', 'recognized', '{}', true, true, now() - interval '2 minutes'),
       ('l2', 'return', 'duplicate', '{}', true, true, now() - interval '1 minute'),
       ('l3', 'return', 'other', '{}', true, true, now())`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('列出這張訂單每筆付款的通知，並帶出該筆付款的退回狀態', async () => {
    expect(await service.findByOrder('biru', 'o1')).toEqual([
      expect.objectContaining({
        id: 'l2',
        refundError: '已關帳無法退刷',
        refundStatus: 'failed',
      }),
      expect.objectContaining({
        id: 'l1',
        refundError: null,
        refundOperatorName: null,
        refundStatus: null,
        refundedAt: null,
      }),
      expect.objectContaining({
        id: 'l0',
        refundOperatorEmail: 'owner@example.com',
        refundOperatorName: '店長',
        refundStatus: 'refunded',
        refundedAt: new Date('2026-12-22T08:00:00Z'),
      }),
    ]);
  });
});
