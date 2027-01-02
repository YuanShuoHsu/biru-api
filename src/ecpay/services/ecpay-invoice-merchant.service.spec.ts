import { EventEmitter2 } from '@nestjs/event-emitter';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  createInvoiceMerchants,
  createMerchantSettings,
  STORE_CREDENTIALS,
  TEST_INVOICE_CREDENTIALS,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { INVOICE_ISSUE_FAILED_EVENT } from '../../events/invoice-issue-failed.event.js';

import type { EcpayInvoiceMerchantService } from './ecpay-invoice-merchant.service.js';
import type { EcpayMerchantsService } from './ecpay-merchants.service.js';
import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

const { merchantId, hashKey, hashIv } = STORE_CREDENTIALS;
const STORE = { merchantId, hashKey, hashIv };
const NEW_STORE = { ...STORE, merchantId: '3085340' };

describe('EcpayInvoiceMerchantService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let settings: EcpayMerchantsService;
  let production: EcpayInvoiceMerchantService;
  let test: EcpayInvoiceMerchantService;

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    vi.stubEnv(
      'FIELD_ENCRYPTION_KEYS',
      `v2:${Buffer.alloc(32, 2).toString('base64')}`,
    );
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    settings = createMerchantSettings(db);
    production = createInvoiceMerchants(db);
    test = createInvoiceMerchants(db, 'Test');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "order", ecpay_invoice_merchant cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      select id, id, id, now(), 'TW', '桃園市', '大園區', '中正東路一段' from unnest(array['a', 'b', 'c']) id;
    `);
  });

  it('正式環境用門市自己的特店，沒有設定時不退回任何共用特店', async () => {
    await settings.setMerchant('a', 'invoice', STORE);

    expect(await production.forStore('a')).toEqual({
      credentials: STORE,
      storeMerchantId: STORE.merchantId,
    });
    expect(await production.forStore('b')).toBeNull();
    await expect(production.get(null)).rejects.toThrow('找不到綠界發票特店');
    await expect(production.get('unknown')).rejects.toThrow('unknown');
  });

  it('測試環境一律用綠界測試特店', async () => {
    await settings.setMerchant('a', 'invoice', STORE);

    const shared = {
      credentials: TEST_INVOICE_CREDENTIALS,
      storeMerchantId: null,
    };
    expect(await test.forStore('a')).toEqual(shared);
    expect(await test.get(STORE.merchantId)).toEqual(TEST_INVOICE_CREDENTIALS);
    expect(await test.listInUse()).toEqual([
      {
        ...shared,
        stores: ['a', 'b', 'c'].map((id) => ({ closedAt: null, id, name: id })),
      },
    ]);
  });

  it('列出使用中的特店與各自的門市，沒有門市在用的不列', async () => {
    await settings.setMerchant('a', 'invoice', STORE);
    await settings.setMerchant('b', 'invoice', NEW_STORE);
    await settings.setMerchant('c', 'invoice', NEW_STORE);
    await settings.removeMerchant('a', 'invoice');

    expect(await production.listInUse()).toEqual([
      {
        credentials: NEW_STORE,
        storeMerchantId: NEW_STORE.merchantId,
        stores: ['b', 'c'].map((id) => ({ closedAt: null, id, name: id })),
      },
    ]);
    expect(await production.get(STORE.merchantId)).toEqual(STORE);
  });

  describe('開立與作廢', () => {
    const issueInvoice = vi.fn();
    const invalidInvoice = vi.fn();
    const issueFailed = vi.fn();
    let service: EcpayOrderInvoiceService;

    const recorded = async () =>
      (await client.query('select status, merchant_id from invoice')).rows;

    beforeEach(async () => {
      issueFailed.mockReset();
      invalidInvoice.mockReset().mockResolvedValue({ RtnCode: 1 });
      issueInvoice.mockReset().mockResolvedValue({
        InvoiceDate: new Date().toISOString().slice(0, 19).replace('T', ' '),
        InvoiceNo: 'AB12345678',
        RandomNumber: '1234',
        RtnCode: 1,
      });
      const eventEmitter = new EventEmitter2();
      eventEmitter.on(INVOICE_ISSUE_FAILED_EVENT, issueFailed);
      service = new EcpayOrderInvoiceService(
        db,
        { issueInvoice } as never,
        {} as never,
        {} as never,
        { invalidInvoice } as never,
        { enqueueIssued: () => Promise.resolve() } as never,
        eventEmitter,
        production,
      );
      await client.exec(`
        insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
        values ('order', '{"name":"客人"}', 'dineIn', '1', 'Credit', 'a', 100, now(), 'OrderProcessing');
        insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
        values ('item', 'latte', '拿鐵', 'order', 1, 100);
        insert into invoice (id, order_id, type, email, created_at, updated_at)
        values ('invoice', 'order', 'personal', 'a@example.com', now() - interval '1 hour', now() - interval '1 hour');
      `);
    });

    it('用門市的特店開立並記下來，門市換特店後仍用原特店作廢', async () => {
      await settings.setMerchant('a', 'invoice', STORE);

      await service.issueForOrder('a', 'order');

      expect(issueInvoice).toHaveBeenCalledWith(STORE, expect.anything());
      expect(await recorded()).toEqual([
        { status: 'issued', merchant_id: STORE.merchantId },
      ]);

      await settings.setMerchant('a', 'invoice', NEW_STORE);
      await service.voidForOrder('a', 'order', {
        buyerConsented: true,
        reason: '測試',
      });

      expect(invalidInvoice).toHaveBeenCalledWith(
        STORE,
        expect.objectContaining({ InvoiceNo: 'AB12345678' }),
      );
    });

    it('沒有設定特店時不送綠界，退回待開立並通知；設定後重試就開出來', async () => {
      await expect(service.issueForOrder('a', 'order')).rejects.toMatchObject({
        response: { code: 'invoiceMerchantMissing' },
      });

      expect(issueInvoice).not.toHaveBeenCalled();
      expect(await recorded()).toEqual([
        { status: 'pending', merchant_id: null },
      ]);

      await client.exec(
        `update invoice set updated_at = now() - interval '1 hour'`,
      );
      await service.retryPendingInvoices();
      expect(issueFailed).toHaveBeenCalledWith(
        expect.objectContaining({ merchantMissing: true, rejection: null }),
      );

      await settings.setMerchant('a', 'invoice', STORE);
      await client.exec(
        `update invoice set updated_at = now() - interval '1 hour'`,
      );
      await service.retryPendingInvoices();
      expect(await recorded()).toEqual([
        { status: 'issued', merchant_id: STORE.merchantId },
      ]);
    });
  });
});
