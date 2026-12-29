import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { testInvoiceMerchants } from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayAttentionService } from './ecpay-attention.service.js';
import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';
import { EcpayStaffMealInvoiceService } from './ecpay-staff-meal-invoice.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

const ORG = 'org';

describe('員工餐視為銷售的發票（PGlite）', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let invoices: EcpayOrderInvoiceService;
  let staffMeals: EcpayStaffMealInvoiceService;
  const issueInvoice = vi.fn();
  const invalidInvoice = vi.fn();
  const enqueueIssued = vi.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    invoices = new EcpayOrderInvoiceService(
      db,
      { issueInvoice } as never,
      {} as never,
      {} as never,
      { invalidInvoice } as never,
      { enqueueIssued } as never,
      new EventEmitter2(),
      testInvoiceMerchants,
    );
    staffMeals = new EcpayStaffMealInvoiceService(
      db,
      { invalidInvoice } as never,
      invoices,
      testInvoiceMerchants,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    let number = 0;
    issueInvoice.mockReset().mockImplementation(() =>
      Promise.resolve({
        InvoiceDate: new Date(Date.now() + 8 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 19)
          .replace('T', ' '),
        InvoiceNo: `AB0000000${++number}`,
        RandomNumber: '1234',
        RtnCode: 1,
      }),
    );
    invalidInvoice.mockReset().mockResolvedValue(undefined);
    await client.exec(
      `truncate refund, invoice, "order", organization cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, telephone) values
         ('${ORG}', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', '+88632345678');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date) values
         ('order', '{"name":"Amy","telephone":"+886912345678"}', 'counter', '1', 'OrderProcessing', 'Cash', '${ORG}', 80, now());
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, staff_benefit, staff_benefit_unit_price) values
         ('meal', 'order', 'carbonara', '卡邦尼', 1, 0, 'meal', 240),
         ('drinks', 'order', 'latte', '拿鐵', 2, 20, 'drink', 100),
         ('paid', 'order', 'cookie', '餅乾', 1, 40, null, null);
       insert into invoice (id, order_id, type, customer_identifier, customer_name, deemed_sale_amount) values
         ('guest', 'order', 'personal', null, null, null),
         ('deemed', 'order', 'company', '12345675', '碧露', 440);`,
    );
  });

  const rows = async () =>
    (
      await client.query(
        `select status, customer_identifier as buyer, deemed_sale_amount as amount, void_reason as reason
         from invoice where deemed_sale_amount is not null order by created_at, status desc`,
      )
    ).rows;

  const refundOf = (orderItemId: string, quantity: number) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, items, created_at)
       values ($1, 'order', 0, 'partial', 'manual', 'settled', $2, now() + interval '1 second')`,
      [`refund-${orderItemId}`, JSON.stringify([{ orderItemId, quantity }])],
    );

  it('付款後開兩張：客人的照實付，視為銷售的照時價以門市為買受人，且不排列印', async () => {
    await invoices.handleOrderPaid({ orderId: 'order' });

    const payloads = issueInvoice.mock.calls.map(
      ([, payload]) => payload as Record<string, unknown>,
    );
    expect(payloads).toHaveLength(2);
    expect(
      payloads.find(({ CustomerIdentifier }) => !CustomerIdentifier),
    ).toMatchObject({ CustomerName: 'Amy', SalesAmount: 80 });
    expect(
      payloads.find(({ CustomerIdentifier }) => CustomerIdentifier),
    ).toMatchObject({
      CustomerIdentifier: '12345675',
      CustomerName: '碧露',
      Items: [
        { ItemCount: 1, ItemName: '卡邦尼', ItemPrice: 240 },
        { ItemCount: 2, ItemName: '拿鐵', ItemPrice: 100 },
      ],
      SalesAmount: 440,
    });
    expect(await rows()).toMatchObject([
      { status: 'issued', amount: '440.00' },
    ]);
  });

  it('招待券抵掉的品項退掉一部分後，照剩下的比例重開，之後不再列為待更正', async () => {
    await client.exec(
      `delete from order_item where id <> 'paid';
       update order_item set order_quantity = 3, unit_price = 40, treat_discount = 100 where id = 'paid';
       update invoice set deemed_sale_amount = 100 where id = 'deemed';`,
    );
    await invoices.handleOrderPaid({ orderId: 'order' });
    issueInvoice.mockClear();
    await refundOf('paid', 1);
    await staffMeals.handleRefundSettled({ orderId: 'order' } as never);

    expect(issueInvoice.mock.calls[0][1]).toMatchObject({
      Items: [{ ItemAmount: 66.67, ItemCount: 1, ItemName: '餅乾' }],
      SalesAmount: 67,
    });

    await client.exec(
      `update invoice set updated_at = now() - interval '1 hour'`,
    );
    issueInvoice.mockClear();
    invalidInvoice.mockClear();
    await staffMeals.retry();
    expect(invalidInvoice).not.toHaveBeenCalled();
  });

  it('退掉部分免費份數後，作廢並照剩下的份數重開；重跑不會再開一次', async () => {
    await invoices.handleOrderPaid({ orderId: 'order' });
    issueInvoice.mockClear();
    await refundOf('drinks', 1);

    await staffMeals.handleRefundSettled({ orderId: 'order' } as never);
    await staffMeals.handleRefundSettled({ orderId: 'order' } as never);

    expect(invalidInvoice).toHaveBeenCalledOnce();
    expect(issueInvoice).toHaveBeenCalledOnce();
    expect(issueInvoice.mock.calls[0][1]).toMatchObject({
      CustomerIdentifier: '12345675',
      SalesAmount: 340,
    });
    expect(await rows()).toEqual([
      {
        status: 'voided',
        buyer: '12345675',
        amount: '440.00',
        reason: '免費供餐取消',
      },
      { status: 'issued', buyer: '12345675', amount: '340.00', reason: null },
    ]);
  });

  it('只退員工自己付錢的品項時不動視為銷售的發票', async () => {
    await invoices.handleOrderPaid({ orderId: 'order' });
    await refundOf('paid', 1);

    await staffMeals.handleRefundSettled({ orderId: 'order' } as never);

    expect(invalidInvoice).not.toHaveBeenCalled();
  });

  it('訂單取消後作廢不重開；還沒開立的直接不開', async () => {
    const cancelled = { orderId: 'order', orderStatus: 'OrderCancelled' };
    await client.exec(`update "order" set order_status = 'OrderCancelled'`);

    await staffMeals.handleOrderStatusUpdated(cancelled as never);
    expect(await rows()).toMatchObject([{ status: 'voided' }]);
    expect(invalidInvoice).not.toHaveBeenCalled();

    await client.exec(
      `update invoice set status = 'issued', invoice_number = 'AB00000009', invoice_date = now(), voided_at = null, void_reason = null where id = 'deemed'`,
    );
    await staffMeals.handleOrderStatusUpdated(cancelled as never);
    expect(invalidInvoice).toHaveBeenCalledOnce();
    expect(issueInvoice).not.toHaveBeenCalled();
    expect(await rows()).toMatchObject([{ status: 'voided' }]);
  });

  it('作廢失敗時留著等排程重試，沒有退到免費份數的訂單不佔名額', async () => {
    await invoices.handleOrderPaid({ orderId: 'order' });
    await refundOf('meal', 1);
    vi.spyOn(invoices, 'isInvalidated').mockResolvedValueOnce(false);
    invalidInvoice.mockRejectedValueOnce(new Error('綠界逾時'));

    await staffMeals.handleRefundSettled({ orderId: 'order' } as never);
    expect(await rows()).toMatchObject([{ status: 'issued' }]);

    await staffMeals.retry();
    expect(await rows()).toHaveLength(1);

    await client.exec(
      `update invoice set updated_at = now() - interval '11 minutes'`,
    );
    await staffMeals.retry();
    expect(await rows()).toMatchObject([
      { status: 'voided', amount: '440.00' },
      { status: 'issued', amount: '200.00' },
    ]);
  });

  it('沒開出來的發票在免費份數全退後由排程作廢，不再佔待開立名額', async () => {
    await refundOf('meal', 1);
    await refundOf('drinks', 2);
    await client.exec(
      `update invoice set updated_at = now() - interval '11 minutes'`,
    );

    await staffMeals.retry();

    expect(await rows()).toMatchObject([
      { status: 'voided', reason: '免費供餐取消' },
    ]);
    expect(invalidInvoice).not.toHaveBeenCalled();
  });

  it('比重開的發票更早建立、之後才確認的退款也會更正，金額已相符的不再處理', async () => {
    await invoices.handleOrderPaid({ orderId: 'order' });
    await refundOf('drinks', 1);
    await client.exec(
      `update refund set created_at = now() - interval '1 day';
       update invoice set updated_at = now() - interval '11 minutes';`,
    );
    issueInvoice.mockClear();

    await staffMeals.retry();
    await client.exec(
      `update invoice set updated_at = now() - interval '11 minutes'`,
    );
    await staffMeals.retry();

    expect(issueInvoice).toHaveBeenCalledOnce();
    expect(await rows()).toMatchObject([
      { status: 'voided', amount: '440.00' },
      { status: 'issued', amount: '340.00' },
    ]);
  });

  it('退掉免費份數後一小時還沒更正的發票列為待處理', async () => {
    const attention = async () =>
      (await new EcpayAttentionService(db).findByOrganization('biru')).map(
        ({ orderId, type }) => ({ orderId, type }),
      );
    await invoices.handleOrderPaid({ orderId: 'order' });
    await client.exec(
      `update invoice set created_at = now() - interval '2 hours'`,
    );
    expect(await attention()).toEqual([]);

    await refundOf('meal', 1);
    expect(await attention()).toEqual([
      { orderId: 'order', type: 'staffMealInvoiceNotCorrected' },
    ]);
  });

  it('同一張訂單同時只能有一張有效的視為銷售發票，也只能有一張有效的客人發票', async () => {
    for (const amount of [null, 100])
      await expect(
        client.query(
          `insert into invoice (id, order_id, type, deemed_sale_amount) values ('again', 'order', 'company', $1)`,
          [amount],
        ),
      ).rejects.toThrow(/duplicate key/);
  });
});
