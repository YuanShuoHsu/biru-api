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
  const invalidAllowance = vi.fn();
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
      { invalidAllowance } as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    invalidAllowance.mockReset().mockResolvedValue({ RtnCode: 1 });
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

  const handmade = (no: string, amount: number, invalid = '0') => ({
    IA_Allow_No: no,
    IA_Date: '2026-12-24 09:00:00',
    IA_Invalid_Status: invalid,
    IA_Invoice_No: 'AB12345678',
    IA_Total_Tax_Amount: amount,
  });

  const retryBySchedule = async () => {
    await client.exec(
      `update refund set invoice_retry_at = now() - interval '1 minute' where invoice_retry_at is not null`,
    );
    await service.repairInterruptedRefunds();
  };

  const settlements = () =>
    rowsOf(
      'select invoice_action, allowance_no, invoice_error, invoice_retry_at from refund order by created_at',
    );

  it('綠界拒絕通知用的電子郵件時，改成不寄通知再開一次', async () => {
    allowanceInvoice.mockRejectedValueOnce(
      new EcpayRejectedError('通知電子信箱格式錯誤', 2007007),
    );

    await expect(refundOneLatte()).resolves.toMatchObject({
      invoiceAction: 'allowance',
      invoiceError: null,
    });
    expect(
      allowanceInvoice.mock.calls.map(([, dto]) => [
        dto.AllowanceNotify,
        dto.NotifyMail,
      ]),
    ).toEqual([
      ['E', 'guest@example.com'],
      ['N', undefined],
    ]);
  });

  it('綠界拒絕開折讓時退款仍完成，由排程自動補開', async () => {
    allowanceInvoice.mockRejectedValueOnce(new EcpayRejectedError('額度不足'));

    await expect(refundOneLatte()).resolves.toMatchObject({
      invoiceAction: 'failed',
      invoiceError: '額度不足',
      invoiceRetryAt: expect.any(Date),
      status: 'settled',
    });
    expect(await rowsOf('select id from invoice_allowance')).toEqual([]);

    await retryBySchedule();

    expect(await settlements()).toEqual([
      {
        allowance_no: 'allow-2',
        invoice_action: 'allowance',
        invoice_error: null,
        invoice_retry_at: null,
      },
    ]);
  });

  it('一直被拒絕也不會停止重試，間隔最長一天', async () => {
    allowanceInvoice.mockRejectedValue(new EcpayRejectedError('額度不足'));
    await refundOneLatte();
    await client.exec('update refund set invoice_attempts = 30');

    await retryBySchedule();

    expect(
      await rowsOf(
        `select invoice_attempts, invoice_retry_at between now() + interval '23 hours' and now() + interval '25 hours' as tomorrow from refund`,
      ),
    ).toEqual([{ invoice_attempts: 31, tomorrow: true }]);
  });

  it('折讓已開立但沒寫入時，由排程補記單號，不再開第二張', async () => {
    await client.exec(
      'alter table invoice_allowance add constraint broken check (false)',
    );
    const refunded = await refundOneLatte().finally(() =>
      client.exec('alter table invoice_allowance drop constraint broken'),
    );
    expect(refunded).toMatchObject({
      invoiceAction: 'failed',
      invoiceRetryAt: expect.any(Date),
    });
    issuedAtEcpay(100);
    listByInvoice.mockResolvedValue([handmade('allow-1', 100)]);

    await retryBySchedule();

    expect(await settlements()).toMatchObject([
      { allowance_no: 'allow-1', invoice_action: 'allowance' },
    ]);
    expect(allowanceInvoice).toHaveBeenCalledOnce();
  });

  describe('兩筆退款的折讓都沒記到時', () => {
    it('各自對回自己的那一張，不作廢也不重開', async () => {
      await client.exec(`
        insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
        values ('cake', 'cake', '蛋糕', 'order', 1, 30);
        update "order" set subtotal = 230;
      `);
      allowanceInvoice.mockRejectedValue(new Error('timeout'));
      for (const orderItemId of ['latte', 'cake'])
        await service.refundOrder('biru', 'order', {
          items: [{ orderItemId, quantity: 1 }],
          reasonCode: 'wrongItem',
        });
      allowanceInvoice.mockClear();
      getIssue.mockReset().mockResolvedValue({
        IIS_Invalid_Status: '0',
        IIS_Remain_Allowance_Amt: 200,
        IIS_Sales_Amount: 230,
      });
      listByInvoice.mockResolvedValue([handmade('cake-allow', 30)]);

      await retryBySchedule();

      expect(await settlements()).toMatchObject([
        { invoice_action: 'failed', invoice_retry_at: expect.any(Date) },
        { allowance_no: 'cake-allow', invoice_action: 'allowance' },
      ]);
      expect(allowanceInvoice).not.toHaveBeenCalled();
      expect(invalidAllowance).not.toHaveBeenCalled();
    });
  });

  it('補正途中店員作廢重開發票時，不蓋掉重設後的狀態', async () => {
    allowanceInvoice.mockRejectedValueOnce(new EcpayRejectedError('額度不足'));
    await refundOneLatte();
    getIssue.mockReset().mockImplementation(async () => {
      await client.exec(
        'update refund set invoice_attempts = 0, invoice_retry_at = now()',
      );
      return { IIS_Invalid_Status: '1' };
    });

    await retryBySchedule();

    expect(await settlements()).toMatchObject([
      { invoice_action: 'failed', invoice_retry_at: expect.any(Date) },
    ]);
  });

  describe('綠界有對不到任何退款的折讓，由店員按重試', () => {
    const retry = (id: string) =>
      service.retryInvoiceSettlement('biru', 'order', id);

    let refundId: string;

    beforeEach(async () => {
      allowanceInvoice.mockRejectedValueOnce(
        new EcpayRejectedError('額度不足'),
      );
      refundId = (await refundOneLatte()).id;
      issuedAtEcpay(170);
      listByInvoice.mockResolvedValue([handmade('handmade', 30)]);
      await retryBySchedule();
      allowanceInvoice.mockClear();
      listByInvoice.mockClear();
    });

    it('排程只列出是哪一張，不會自己作廢', async () => {
      expect(await settlements()).toEqual([
        {
          allowance_no: null,
          invoice_action: 'failed',
          invoice_error: expect.stringContaining('handmade（30 元）'),
          invoice_retry_at: null,
        },
      ]);
      expect(invalidAllowance).not.toHaveBeenCalled();
      expect(allowanceInvoice).not.toHaveBeenCalled();
    });

    it('作廢列出的折讓，再照退款金額開立', async () => {
      await expect(retry(refundId)).resolves.toMatchObject({
        allowanceNo: expect.stringContaining('allow-'),
        invoiceAction: 'allowance',
        invoiceError: null,
      });
      expect(invalidAllowance).toHaveBeenCalledExactlyOnceWith(
        TEST_INVOICE_CREDENTIALS,
        {
          AllowanceNo: 'handmade',
          InvoiceNo: 'AB12345678',
          Reason: '與退款紀錄不符',
        },
      );
      expect(allowanceInvoice).toHaveBeenCalledExactlyOnceWith(
        TEST_INVOICE_CREDENTIALS,
        expect.objectContaining({ AllowanceAmount: 100 }),
      );
    });

    it('以前的錯誤訊息列過的折讓，先說明會作廢，再按一次才作廢', async () => {
      await client.exec(
        `update refund set invoice_error = '綠界有還沒對到退款的折讓：handmade（30 元）'`,
      );

      await expect(retry(refundId)).resolves.toMatchObject({
        invoiceError: expect.stringContaining('會作廢這些折讓'),
      });
      expect(invalidAllowance).not.toHaveBeenCalled();
    });

    it('屬於另一筆還沒記好的退款時，按了也不作廢', async () => {
      await client.exec(`
        insert into refund (id, order_id, amount, scope, channel, status, invoice_action, invoice_error)
        values ('legacy', 'order', 30, 'partial', 'manual', 'settled', 'allowance', '折讓已開立但本機未寫入');
      `);

      await expect(retry(refundId)).resolves.toMatchObject({
        invoiceAction: 'failed',
        invoiceRetryAt: expect.any(Date),
      });
      expect(invalidAllowance).not.toHaveBeenCalled();
    });

    it('按下時多出沒列過的折讓，先列出來不作廢', async () => {
      listByInvoice.mockResolvedValue([
        handmade('handmade', 20),
        handmade('another', 10),
      ]);

      await expect(retry(refundId)).resolves.toMatchObject({
        invoiceError: expect.stringContaining('another（10 元）'),
        invoiceRetryAt: null,
      });
      expect(invalidAllowance).not.toHaveBeenCalled();
      expect(allowanceInvoice).not.toHaveBeenCalled();
    });

    it('綠界上沒有折讓就重新開立', async () => {
      issuedAtEcpay(200);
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
