import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { testInvoiceMerchants } from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

describe('EcpayOrderInvoiceService 已開立的發票（PGlite）', () => {
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;
  let service: EcpayOrderInvoiceService;
  const invalidInvoice = vi.fn();
  const issueInvoice = vi.fn();
  const enqueue = vi.fn();
  const hasPrinter = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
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
      buyerConsented: true,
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

  const buyers = {
    公司: {
      customerAddr: '台北市中正區愛國西路2號',
      customerIdentifier: '03732303',
      customerName: '財政部',
      type: 'company',
    },
    個人紙本: { type: 'personal' },
    手機條碼: {
      carrierNum: '/ABC1234',
      carrierType: 'mobile',
      type: 'personal',
    },
    自然人憑證: {
      carrierNum: 'AB12345678901234',
      carrierType: 'certificate',
      type: 'personal',
    },
    捐贈: { donateCode: '919', type: 'donate' },
  } as const;
  type BuyerName = keyof typeof buyers;
  const names = Object.keys(buyers) as BuyerName[];

  const sent: Record<BuyerName, object> = {
    公司: {
      CarrierType: '',
      CustomerAddr: '台北市中正區愛國西路2號',
      CustomerIdentifier: '03732303',
      CustomerName: '財政部',
      Donation: '0',
      Print: '1',
    },
    個人紙本: {
      CarrierType: '',
      CustomerAddr: expect.stringContaining('中正東路一段'),
      CustomerName: '客人',
      Donation: '0',
      Print: '1',
    },
    手機條碼: {
      CarrierNum: '/ABC1234',
      CarrierType: '3',
      CustomerName: '客人',
      Donation: '0',
      Print: '0',
    },
    自然人憑證: {
      CarrierNum: 'AB12345678901234',
      CarrierType: '2',
      CustomerName: '客人',
      Donation: '0',
      Print: '0',
    },
    捐贈: {
      CarrierType: '',
      CustomerName: '客人',
      Donation: '1',
      LoveCode: '919',
      Print: '0',
    },
  };

  const empty = {
    carrierNum: null,
    carrierType: null,
    customerAddr: null,
    customerIdentifier: null,
    customerName: null,
    donateCode: null,
  };

  const setBuyer = (name: BuyerName) =>
    db
      .update(schema.invoice)
      .set({ ...empty, ...buyers[name] })
      .where(eq(schema.invoice.id, 'inv'));

  const RECIPIENT_KEYS = [
    'CarrierNum',
    'CarrierType',
    'CustomerAddr',
    'CustomerIdentifier',
    'CustomerName',
    'Donation',
    'LoveCode',
    'Print',
  ];

  const sentRecipient = () =>
    Object.fromEntries(
      Object.entries(issueInvoice.mock.calls[0][1]).filter(
        ([key, value]) => RECIPIENT_KEYS.includes(key) && value !== undefined,
      ),
    );

  it.each(names.flatMap((from) => names.map((to) => [from, to] as const)))(
    '%s發票可以改開成%s，不留下原本的買受人資料',
    async (from, to) => {
      await setBuyer(from);

      await service.voidForOrder('biru', 'order', {
        buyerConsented: true,
        invoice: buyers[to],
        reason: '發票開錯',
      });

      expect(sentRecipient()).toEqual(sent[to]);
      expect(
        await db.query.invoice.findFirst({
          where: eq(schema.invoice.status, 'issued'),
        }),
      ).toMatchObject({ ...empty, ...buyers[to] });
    },
  );

  it.each(names)('%s發票不改買受人時照原本的資料重開', async (name) => {
    await setBuyer(name);

    await service.voidForOrder('biru', 'order', {
      buyerConsented: true,
      reason: '印壞了',
    });

    expect(sentRecipient()).toEqual(sent[name]);
  });

  it('訂單已取消時只作廢，不用帶來的資料重開', async () => {
    await client.exec(`update "order" set order_status = 'OrderCancelled'`);

    await service.voidForOrder('biru', 'order', {
      buyerConsented: true,
      invoice: buyers.公司,
      reason: '訂單取消',
    });

    expect(issueInvoice).not.toHaveBeenCalled();
    expect(await invoices()).toEqual([
      { invoice_number: 'AB12345678', status: 'voided', type: 'personal' },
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

      await service.voidForOrder('biru', 'order', {
        buyerConsented: true,
        reason: '印壞了',
      });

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
