import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { invoice, type Invoice } from '../db/schema/invoices.js';
import { order, type PaymentMethod } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { CheckoutDefaultsService } from './checkout-defaults.service.js';

describe('CheckoutDefaultsService.findForUser', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CheckoutDefaultsService;

  const placeOrder = async (
    id: string,
    userId: string,
    minutesAgo: number,
    {
      paymentMethod = 'Credit',
      total = '100',
      ...invoiceChoice
    }: Partial<Invoice> & {
      paymentMethod?: PaymentMethod;
      total?: string;
    } = {},
  ) => {
    await db.insert(order).values({
      id,
      createdAt: new Date(Date.now() - minutesAgo * 60_000),
      customer: { name: '客人' },
      mode: 'pickup',
      orderNumber: id,
      paymentMethod,
      sellerId: 'org',
      subtotal: total,
      userId,
    });
    await db
      .insert(invoice)
      .values({ id, orderId: id, type: 'personal', ...invoiceChoice });
  };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    await client.exec(
      `insert into "user" (id, name, first_name, last_name, email) values
         ('none', '甲', '甲', '甲', 'none@example.com'),
         ('regular', '乙', '乙', '乙', 'regular@example.com'),
         ('company', '丙', '丙', '丙', 'company@example.com');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    service = new CheckoutDefaultsService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(() => client.close());

  it('沿用自己最近一張訂單的載具與付款方式，略過不用付款的訂單', async () => {
    await placeOrder('older', 'regular', 30, { paymentMethod: 'TWQR' });
    await placeOrder('last', 'regular', 20, {
      carrierNum: '/AB12345',
      carrierType: 'mobile',
      paymentMethod: 'Jkopay',
    });
    await placeOrder('free', 'regular', 10, { total: '0' });

    await expect(service.findForUser('regular')).resolves.toEqual({
      invoice: {
        carrierNum: '/AB12345',
        carrierType: 'mobile',
        type: 'personal',
      },
      payment: 'Jkopay',
    });
    await expect(service.findForUser('none')).resolves.toEqual({
      invoice: null,
      payment: null,
    });
  });

  it('資料不齊的統編發票不沿用', async () => {
    await placeOrder('incomplete', 'company', 1, {
      customerIdentifier: '12345675',
      type: 'company',
    });

    await expect(service.findForUser('company')).resolves.toEqual({
      invoice: null,
      payment: 'Credit',
    });
  });
});
