import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  TEST_INVOICE_CREDENTIALS,
  testInvoiceMerchants,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

describe('EcpayOrderInvoiceService 已開立的發票（PGlite）', () => {
  let client: PGlite;
  let service: EcpayOrderInvoiceService;
  const invalidInvoice = vi.fn();
  const issueInvoice = vi.fn();
  const enqueue = vi.fn();
  const hasPrinter = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayOrderInvoiceService(
      db as unknown as DrizzleDB,
      { issueInvoice } as never,
      {} as never,
      {} as never,
      { invalidInvoice } as never,
      { enqueue, enqueueIssued: vi.fn(), hasPrinter } as never,
      new EventEmitter2(),
      testInvoiceMerchants,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    enqueue.mockReset();
    hasPrinter.mockReset().mockResolvedValue(true);
    invalidInvoice.mockReset();
    issueInvoice.mockReset().mockResolvedValue({
      InvoiceDate: '2026-12-23 10:00:00',
      InvoiceNo: 'CD87654321',
      RandomNumber: '1234',
      RtnCode: 1,
    });
    await client.exec(`
      truncate "order", organization cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('biru', 'biru', 'biru', now(), 'TW', '大園區', '桃園市', '中正東路一段');
      insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
      values ('order', '{"name":"客人"}', 'dineIn', '1', 'Cash', 'biru', 100, now(), 'OrderProcessing');
      insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
      values ('latte', 'latte', '拿鐵', 'order', 1, 100);
      insert into invoice (id, order_id, type, status, invoice_number, invoice_date, printed_at)
      values ('inv', 'order', 'personal', 'issued', 'AB12345678', now(), now());
    `);
  });

  const invoices = async () =>
    (
      await client.query(
        'select invoice_number, status, type from invoice order by created_at',
      )
    ).rows;

  it('作廢後立刻以相同買受人重開一張', async () => {
    const reissued = await service.voidForOrder('biru', 'order', {
      reason: '印壞了',
    });

    expect(reissued).toMatchObject({
      invoiceNumber: 'CD87654321',
      status: 'issued',
    });
    expect(await invoices()).toEqual([
      { invoice_number: 'AB12345678', status: 'voided', type: 'personal' },
      { invoice_number: 'CD87654321', status: 'issued', type: 'personal' },
    ]);
  });

  it('個人發票補打統編時重開成公司發票', async () => {
    await service.voidForOrder('biru', 'order', {
      customerIdentifier: '12345675',
      customerName: '範例咖啡有限公司',
      reason: '補打統編',
    });

    expect(issueInvoice).toHaveBeenCalledExactlyOnceWith(
      TEST_INVOICE_CREDENTIALS,
      expect.objectContaining({
        CustomerIdentifier: '12345675',
        CustomerName: '範例咖啡有限公司',
        Print: '1',
      }),
    );
    expect(await invoices()).toEqual([
      { invoice_number: 'AB12345678', status: 'voided', type: 'personal' },
      { invoice_number: 'CD87654321', status: 'issued', type: 'company' },
    ]);
  });

  // 沒開成的折讓：綠界拒絕（failed），或已開立但本機沒寫入（allowance 帶錯誤）；發票能作廢代表綠界上已沒有折讓
  it.each(['failed', 'allowance'])(
    '部分退款的折讓沒有開成功時作廢重開，折讓排回來補開在新發票上（%s）',
    async (action) => {
      await client.exec(`
        insert into refund (id, order_id, amount, channel, scope, status, reason_code, invoice_action, invoice_error, invoice_attempts)
        values ('refund', 'order', 40, 'manual', 'partial', 'settled', 'wrongItem', '${action}', '額度不足', 8);
      `);

      await service.voidForOrder('biru', 'order', { reason: '印壞了' });

      expect(
        (
          await client.query(
            `select invoice_action, invoice_attempts, invoice_retry_at <= now() as due from refund`,
          )
        ).rows,
      ).toEqual([{ due: true, invoice_action: 'failed', invoice_attempts: 0 }]);
    },
  );

  it('重設為未列印後記下次數與原因，並重新排入正本', async () => {
    await service.resetPrintForOrder('biru', 'order', '卡紙沒印出來');

    expect(
      (
        await client.query(
          'select printed_at, print_reset_count, print_reset_reason from invoice',
        )
      ).rows,
    ).toEqual([
      {
        printed_at: null,
        print_reset_count: 1,
        print_reset_reason: '卡紙沒印出來',
      },
    ]);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith('inv', 'biru', 'original');
  });

  it('門市沒有發票機時只重設，不排列印', async () => {
    hasPrinter.mockResolvedValue(false);

    await service.resetPrintForOrder('biru', 'order', '卡紙沒印出來');

    expect(enqueue).not.toHaveBeenCalled();
  });
});
