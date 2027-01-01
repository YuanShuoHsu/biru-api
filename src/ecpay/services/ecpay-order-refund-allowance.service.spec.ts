import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import {
  TEST_INVOICE_CREDENTIALS,
  testInvoiceMerchants,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../../generated/i18n.generated.js';

import { EcpayRejectedError } from '../utils/ecpay.js';

import { EcpayOrderRefundService } from './ecpay-order-refund.service.js';

describe('EcpayOrderRefundService 退款開折讓（PGlite）', () => {
  let client: PGlite;
  let service: EcpayOrderRefundService;
  const allowanceInvoice = vi.fn();
  const getIssue = vi.fn();
  const invalidInvoice = vi.fn();
  const listByInvoice = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayOrderRefundService(
      db as unknown as DrizzleDB,
      {} as never,
      { invalidInvoice } as never,
      { allowanceInvoice } as never,
      {} as never,
      { getIssue } as never,
      {
        inferItemDiscounts: vi.fn().mockResolvedValue(null),
        restore: vi.fn(),
        revokeUnearnedSpendCoupons: vi.fn(),
      } as never,
      { restoreAll: vi.fn() } as never,
      { revokeForOrder: vi.fn() } as never,
      new EventEmitter2(),
      { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
      { refresh: vi.fn() } as never,
      {} as never,
      testInvoiceMerchants,
      { listByInvoice } as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    invalidInvoice.mockReset();
    listByInvoice.mockReset().mockResolvedValue([]);
    issuedAtEcpay(200);
    allowanceInvoice.mockReset().mockImplementation((_, { AllowanceAmount }) =>
      Promise.resolve({
        IA_Allow_No: `allow-${allowanceInvoice.mock.calls.length}`,
        IA_Date: '2026-12-23 10:00:00',
        IA_Remain_Allowance_Amt: 200 - AllowanceAmount,
      }),
    );
    await client.exec(`
      truncate refund, order_item, "order", organization cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
      values ('order', '{"name":"客人","email":"guest@example.com"}', 'dineIn', '1', 'Cash', 'org', 200, now(), 'OrderDelivered');
      insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
      values ('latte', 'latte', '拿鐵', 'order', 2, 100);
      insert into invoice (id, order_id, type, status, invoice_number, invoice_date)
      values ('inv', 'order', 'personal', 'issued', 'AB12345678', now());
    `);
  });

  const issuedAtEcpay = (remaining: number) =>
    getIssue.mockReset().mockResolvedValue({
      IIS_Invalid_Status: '0',
      IIS_Remain_Allowance_Amt: remaining,
      IIS_Sales_Amount: 200,
    });

  const refundOneLatte = () =>
    service.refundOrder('biru', 'order', {
      items: [{ orderItemId: 'latte', quantity: 1 }],
      reason: '送錯餐',
      reasonCode: 'wrongItem',
    });

  const rowsOf = async (query: string) => (await client.query(query)).rows;

  it('部分退款以退掉的品項與金額開折讓，發票維持有效', async () => {
    const result = await refundOneLatte();

    expect(allowanceInvoice).toHaveBeenCalledExactlyOnceWith(
      TEST_INVOICE_CREDENTIALS,
      expect.objectContaining({
        AllowanceAmount: 100,
        InvoiceNo: 'AB12345678',
        Items: [
          expect.objectContaining({
            ItemAmount: 100,
            ItemCount: 1,
            ItemName: '拿鐵',
          }),
        ],
        Reason: '送錯餐',
      }),
    );
    expect(invalidInvoice).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      allowanceNo: 'allow-1',
      invoiceAction: 'allowance',
      scope: 'partial',
      status: 'settled',
    });
    expect(
      await rowsOf('select allowance_no, amount from invoice_allowance'),
    ).toEqual([{ allowance_no: 'allow-1', amount: '100.00' }]);
    expect(await rowsOf('select status from invoice')).toEqual([
      { status: 'issued' },
    ]);
  });

  it('開過折讓後退完剩下的品項，改開第二張折讓而不作廢發票', async () => {
    await refundOneLatte();
    const result = await refundOneLatte();

    expect(invalidInvoice).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      allowanceNo: 'allow-2',
      invoiceAction: 'allowance',
      scope: 'full',
    });
    expect(
      await rowsOf('select sum(amount) as amount from invoice_allowance'),
    ).toEqual([{ amount: '200.00' }]);
    expect(await rowsOf('select order_status from "order"')).toEqual([
      { order_status: 'OrderReturned' },
    ]);
  });

  it('發票已過可作廢的期間時，全額退款改開折讓', async () => {
    await client.exec(
      `update invoice set invoice_date = now() - interval '100 days'`,
    );

    await service.refundOrder('biru', 'order', { reasonCode: 'wrongItem' });

    expect(invalidInvoice).not.toHaveBeenCalled();
    expect(allowanceInvoice).toHaveBeenCalledExactlyOnceWith(
      TEST_INVOICE_CREDENTIALS,
      expect.objectContaining({ AllowanceAmount: 200 }),
    );
  });

  it('綠界拒絕作廢時改開折讓', async () => {
    invalidInvoice.mockRejectedValue(new EcpayRejectedError('不可作廢'));

    const result = await service.refundOrder('biru', 'order', {
      reasonCode: 'wrongItem',
    });

    expect(result).toMatchObject({ invoiceAction: 'allowance' });
    expect(allowanceInvoice).toHaveBeenCalledOnce();
  });

  it('綠界拒絕開折讓時退款仍完成，並記下要人工處理的原因', async () => {
    allowanceInvoice.mockRejectedValue(new EcpayRejectedError('額度不足'));

    const result = await refundOneLatte();

    expect(result).toMatchObject({
      invoiceAction: 'failed',
      invoiceError: '額度不足',
      status: 'settled',
    });
    expect(await rowsOf('select id from invoice_allowance')).toEqual([]);
  });

  describe('折讓沒開成、系統不再自動重試時，由店員按重試', () => {
    const handmade = (no: string, amount: number, invalid = '0') => ({
      IA_Allow_No: no,
      IA_Date: '2026-12-24 09:00:00',
      IA_Invalid_Status: invalid,
      IA_Invoice_No: 'AB12345678',
      IA_Total_Tax_Amount: amount,
    });
    const retry = (id: string) =>
      service.retryInvoiceSettlement('biru', 'order', id);

    let refundId: string;

    beforeEach(async () => {
      allowanceInvoice.mockRejectedValueOnce(
        new EcpayRejectedError('額度不足'),
      );
      refundId = (await refundOneLatte()).id;
      allowanceInvoice.mockClear();
    });

    it('綠界上沒有折讓就重新開立', async () => {
      await expect(retry(refundId)).resolves.toMatchObject({
        allowanceNo: 'allow-1',
        invoiceAction: 'allowance',
        invoiceError: null,
        invoiceRetryAt: null,
      });
      expect(allowanceInvoice).toHaveBeenCalledOnce();
    });

    it('已在綠界後台手動開好同金額的折讓時，補記單號結案，不再開第二張', async () => {
      issuedAtEcpay(100);
      listByInvoice.mockResolvedValue([
        handmade('voided', 100, '1'),
        handmade('handmade', 100),
      ]);

      await expect(retry(refundId)).resolves.toMatchObject({
        allowanceNo: 'handmade',
        invoiceAction: 'allowance',
        invoiceError: null,
      });
      expect(allowanceInvoice).not.toHaveBeenCalled();
      expect(listByInvoice).toHaveBeenCalledExactlyOnceWith(
        TEST_INVOICE_CREDENTIALS,
        {
          invoiceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          invoiceNumber: 'AB12345678',
        },
      );
      expect(
        await rowsOf(
          'select allowance_no, amount, refund_id, remaining_amount from invoice_allowance',
        ),
      ).toEqual([
        {
          allowance_no: 'handmade',
          amount: '100.00',
          refund_id: refundId,
          remaining_amount: '100.00',
        },
      ]);
    });

    it('同金額的另一筆退款已有折讓紀錄時，不會把那一張當成自己的', async () => {
      // 過了可作廢的期間，退完剩下的品項才會開折讓而不是作廢發票
      await client.exec(
        `update invoice set invoice_date = now() - interval '100 days'`,
      );
      const other = await refundOneLatte();
      expect(other.invoiceAction).toBe('allowance');
      allowanceInvoice.mockClear();
      issuedAtEcpay(100);

      await retry(refundId);

      expect(listByInvoice).not.toHaveBeenCalled();
      expect(allowanceInvoice).toHaveBeenCalledOnce();
      expect(
        await rowsOf('select sum(amount) as amount from invoice_allowance'),
      ).toEqual([{ amount: '200.00' }]);
    });

    it('綠界上的折讓金額不符時不補開，說明要處理哪一張', async () => {
      issuedAtEcpay(170);
      listByInvoice.mockResolvedValue([handmade('handmade', 30)]);

      await expect(retry(refundId)).resolves.toMatchObject({
        invoiceAction: 'failed',
        invoiceError: expect.stringContaining('handmade（30 元）'),
        invoiceRetryAt: null,
      });
      expect(allowanceInvoice).not.toHaveBeenCalled();
    });

    it('以前只記下「需人工補紀錄」的折讓也能補上單號', async () => {
      await client.exec(
        `update refund set invoice_action = 'allowance', invoice_error = '折讓已開立但本機未寫入'`,
      );
      issuedAtEcpay(100);
      listByInvoice.mockResolvedValue([handmade('lost', 100)]);

      await expect(retry(refundId)).resolves.toMatchObject({
        allowanceNo: 'lost',
        invoiceAction: 'allowance',
        invoiceError: null,
      });
    });

    it('剩下的品項退完後發票已作廢，重試就直接結案', async () => {
      const other = await refundOneLatte();
      expect(other.invoiceAction).toBe('voided');

      await expect(retry(refundId)).resolves.toMatchObject({
        invoiceError: null,
        invoiceRetryAt: null,
      });
      expect(allowanceInvoice).not.toHaveBeenCalled();
    });

    it('連按兩次只開一張，已經處理完的不能再重試', async () => {
      const results = await Promise.allSettled([
        retry(refundId),
        retry(refundId),
      ]);

      expect(results.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      await expect(retry(refundId)).rejects.toMatchObject({ status: 409 });
      expect(allowanceInvoice).toHaveBeenCalledOnce();
    });

    it('綠界暫時沒回應時回到自動重試', async () => {
      getIssue.mockReset().mockRejectedValue(new Error('timeout'));

      await expect(retry(refundId)).resolves.toMatchObject({
        invoiceAction: 'failed',
        invoiceRetryAt: expect.any(Date),
      });
      await expect(retry(refundId)).rejects.toMatchObject({ status: 409 });
    });

    it('找不到別的訂單或門市的退款', async () => {
      await expect(
        service.retryInvoiceSettlement('biru', 'other', refundId),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
});
