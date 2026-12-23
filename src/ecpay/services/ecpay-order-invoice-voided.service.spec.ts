import { PGlite } from '@electric-sql/pglite';
import { NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import { invoice } from '../../db/schema/invoices.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayAttentionService } from './ecpay-attention.service.js';
import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

describe('EcpayOrderInvoiceService.findVoidedForOrder（PGlite）', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: EcpayOrderInvoiceService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayOrderInvoiceService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new EventEmitter2(),
    );

    for (const slug of ['biru', 'other'])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [slug],
      );
    await client.exec(`
      insert into "user" (id, name, email, first_name) values ('staff', '小明', 'staff@example.com', '小明');
      insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
      values ('order', '{"name":"客人"}', 'dineIn', '1', 'Cash', 'biru', 100, now(), 'OrderDelivered');
    `);
    await db.insert(invoice).values([
      {
        id: 'first',
        orderId: 'order',
        type: 'personal',
        status: 'voided',
        invoiceNumber: 'AB00000001',
        voidedAt: new Date('2026-11-01T01:00:00Z'),
        voidedBy: 'staff',
        voidReason: '統編開錯',
      },
      {
        id: 'second',
        orderId: 'order',
        type: 'company',
        status: 'voided',
        invoiceNumber: 'AB00000002',
        voidedAt: new Date('2026-11-02T01:00:00Z'),
        voidedBy: 'deleted-user',
        voidReason: '抬頭開錯',
      },
      {
        id: 'reconciled',
        orderId: 'order',
        type: 'company',
        status: 'voided',
        invoiceNumber: 'AB00000003',
        voidedAt: new Date('2026-11-03T01:00:00Z'),
      },
      {
        id: 'legacy',
        orderId: 'order',
        type: 'personal',
        status: 'voided',
        invoiceNumber: 'AB00000000',
      },
      {
        id: 'active',
        orderId: 'order',
        type: 'company',
        status: 'issued',
        invoiceNumber: 'AB00000004',
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只回傳已作廢的發票，新的在前，並帶出作廢人員姓名、email 與原因', async () => {
    const voided = await service.findVoidedForOrder('biru', 'order');

    expect(
      voided.map(
        ({ id, reason, operatorName, operatorEmail, operatorDeleted }) => ({
          id,
          reason,
          operatorName,
          operatorEmail,
          operatorDeleted,
        }),
      ),
    ).toEqual([
      {
        id: 'reconciled',
        reason: null,
        operatorName: null,
        operatorEmail: null,
        operatorDeleted: false,
      },
      {
        id: 'second',
        reason: '抬頭開錯',
        operatorName: null,
        operatorEmail: null,
        operatorDeleted: true,
      },
      {
        id: 'first',
        reason: '統編開錯',
        operatorName: '小明',
        operatorEmail: 'staff@example.com',
        operatorDeleted: false,
      },
      {
        id: 'legacy',
        reason: null,
        operatorName: null,
        operatorEmail: null,
        operatorDeleted: false,
      },
    ]);
  });

  it('門市不存在時回 404', async () => {
    await expect(
      service.findVoidedForOrder('missing', 'order'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('其他門市的訂單回 404', async () => {
    await expect(
      service.findVoidedForOrder('other', 'order'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('EcpayOrderInvoiceService.voidForOrder 是否重開（PGlite）', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: EcpayOrderInvoiceService;
  const invalidInvoice = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new EcpayOrderInvoiceService(
      db,
      {} as never,
      {} as never,
      {} as never,
      { invalidInvoice } as never,
      {} as never,
      new EventEmitter2(),
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('biru', 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it.each([
    ['OrderCancelled', ['voided']],
    ['OrderReturned', ['voided']],
    ['OrderPaymentDue', ['pending', 'voided']],
  ])('%s 作廢後的發票為 %j', async (orderStatus, statuses) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
       values ($1, '{"name":"客人"}', 'dineIn', $1, 'Cash', 'biru', 100, $2)`,
      [orderStatus, orderStatus],
    );
    await client.query(
      `insert into invoice (id, order_id, type, status, invoice_number, invoice_date)
       values ($1, $1, 'personal', 'issued', 'AB12345678', now())`,
      [orderStatus],
    );

    const result = await service.voidForOrder('biru', orderStatus, {
      reason: '訂單取消',
    });

    expect(invalidInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ InvoiceNo: 'AB12345678', Reason: '訂單取消' }),
    );
    expect(result.status).toBe(statuses[0]);
    expect(
      (
        await client.query<{ status: string }>(
          'select status from invoice where order_id = $1',
          [orderStatus],
        )
      ).rows
        .map(({ status }) => status)
        .sort(),
    ).toEqual(statuses);
  });

  it('全額退款時沒處理成的發票，手動作廢後不再列為待處理', async () => {
    await client.exec(`
      insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
      values ('refunded', '{"name":"客人"}', 'dineIn', 'refunded', 'Cash', 'biru', 100, now(), 'OrderReturned');
      insert into invoice (id, order_id, type, status, invoice_number, invoice_date)
      values ('refunded', 'refunded', 'personal', 'issued', 'AB12345678', now());
      insert into refund (id, order_id, amount, scope, channel, status, reason_code, invoice_action, invoice_error, created_at)
      values ('refunded', 'refunded', 100, 'full', 'manual', 'settled', 'other', 'failed', '綠界拒絕', now() - interval '1 day');
    `);
    const attention = new EcpayAttentionService(db);
    const listed = async () =>
      (await attention.findByOrganization('biru')).map(({ type }) => type);

    expect(await listed()).toEqual(['invoiceSettlementFailed']);

    await service.voidForOrder('biru', 'refunded', { reason: '訂單退款' });

    expect(await listed()).toEqual([]);
  });
});
