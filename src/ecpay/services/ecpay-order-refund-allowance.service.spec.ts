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
  const invalidInvoice = vi.fn();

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
      {} as never,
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
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    invalidInvoice.mockReset();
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
});
