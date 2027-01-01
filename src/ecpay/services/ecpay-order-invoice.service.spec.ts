import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { testInvoiceMerchants } from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import { invoice } from '../../db/schema/invoices.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { INVOICE_ISSUE_FAILED_EVENT } from '../../events/invoice-issue-failed.event.js';

import { EcpayOrderInvoiceService } from './ecpay-order-invoice.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

const ORG = 'org';

describe('EcpayOrderInvoiceService.retryPendingInvoices（PGlite）', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: EcpayOrderInvoiceService;
  let issued: string[];
  const eventEmitter = new EventEmitter2();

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
      eventEmitter,
      testInvoiceMerchants,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate invoice, "order", organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    issued = [];
    vi.spyOn(
      service as unknown as { issueQuietly: (orderId: string) => unknown },
      'issueQuietly',
    ).mockImplementation((orderId) => {
      issued.push(orderId);
      return Promise.resolve();
    });
  });

  const addPending = async (
    id: string,
    minutesAgo: number,
    orderStatus = 'OrderDelivered',
    {
      customer = { telephone: '+886912345678' },
      deemedSaleAmount = null,
      email = null,
      paymentMethod = 'Cash',
    }: {
      customer?: { email?: string; telephone?: string };
      deemedSaleAmount?: string | null;
      email?: string | null;
      paymentMethod?: string;
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
       values ($1, $4, 'dineIn', $1, $5, $2, 100, now(), $3)`,
      [
        id,
        ORG,
        orderStatus,
        JSON.stringify({ name: '客人', ...customer }),
        paymentMethod,
      ],
    );
    await db.insert(invoice).values({
      id,
      deemedSaleAmount,
      email,
      orderId: id,
      type: 'personal',
      updatedAt: new Date(Date.now() - minutesAgo * 60_000),
    });
  };

  it('已全額退款的訂單不佔重試名額，其他待開立發票仍會重試', async () => {
    for (let index = 0; index < 20; index++)
      await addPending(`returned-${index}`, 120 + index, 'OrderReturned');
    await addPending('paid', 30);

    await service.retryPendingInvoices();

    expect(issued).toEqual(['paid']);
  });

  it('從最久沒更新的待開立發票開始重試', async () => {
    for (let index = 0; index < 21; index++)
      await addPending(`paid-${index}`, 30 + index);

    await service.retryPendingInvoices();

    expect(issued).toEqual(
      Array.from({ length: 20 }, (_, index) => `paid-${20 - index}`),
    );
  });

  it('電子郵件和電話都沒有的訂單不送綠界、只提醒店員，補上任一項後恢復', async () => {
    const failed = vi.fn();
    eventEmitter.on(INVOICE_ISSUE_FAILED_EVENT, failed);
    await addPending('blank', 60, undefined, { customer: {} });
    await addPending('not-a-phone', 50, undefined, {
      customer: { email: '', telephone: '無' },
    });
    await addPending('by-email', 30, undefined, {
      customer: { email: 'a@example.com' },
    });
    await addPending('by-invoice-email', 29, undefined, {
      customer: {},
      email: 'a@example.com',
    });

    await service.retryPendingInvoices();
    eventEmitter.off(INVOICE_ISSUE_FAILED_EVENT, failed);

    expect(issued).toEqual(['by-email', 'by-invoice-email']);
    expect(failed.mock.calls.map(([event]) => event as unknown)).toEqual(
      ['blank', 'not-a-phone'].map((orderId) => ({
        merchantMissing: false,
        orderId,
        previousAttemptAt: expect.any(Date) as Date,
        rejection: '訂單沒有電子郵件和電話，補上其中一項後會自動開立',
      })),
    );

    issued = [];
    await client.exec(
      `update "order" set customer = '{"name":"客人","telephone":"+886912345678"}' where id = 'blank';
       update invoice set updated_at = now() - interval '1 hour' where id in ('blank', 'not-a-phone')`,
    );
    await service.retryPendingInvoices();
    expect(issued).toContain('blank');
    expect(issued).not.toContain('not-a-phone');
  });

  it('缺聯絡方式的訂單再多也不會卡住其他待開立發票', async () => {
    for (let index = 0; index < 20; index++)
      await addPending(`blank-${index}`, 120 + index, undefined, {
        customer: {},
      });
    await addPending('paid', 30);

    await service.retryPendingInvoices();
    await service.retryPendingInvoices();

    expect(issued).toEqual(['paid']);
  });

  it('外送用門市電話開立、員工餐優先用門市電話', async () => {
    await addPending('delivery', 33, undefined, { paymentMethod: 'UberEats' });
    await addPending('meal-blank', 32, undefined, {
      customer: {},
      deemedSaleAmount: '100',
    });
    await addPending('meal-phone', 31, undefined, { deemedSaleAmount: '100' });

    await service.retryPendingInvoices();
    expect(issued).toEqual(['meal-phone']);

    issued = [];
    await client.exec(
      `update organization set telephone = '03-1234567';
       update invoice set updated_at = now() - interval '1 hour'`,
    );
    await service.retryPendingInvoices();
    expect(issued.sort()).toEqual(['delivery', 'meal-blank', 'meal-phone']);
  });
});
