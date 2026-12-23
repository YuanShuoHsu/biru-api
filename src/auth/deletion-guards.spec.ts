import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { assertUserDeletable, getDeletableUserIds } from './deletion-guards.js';

describe('還有沒用完的預購券時不能刪除帳號', () => {
  let client: PGlite;
  let db: Transaction;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email)
         select id, id, id, id || '@example.com' from unnest(array['none', 'unpaid', 'issuing', 'unused', 'used']) as id;
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 1, 100);
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, payment_date, prepaid_plan_id) values
         ('unpaid', '{"name":"a"}', 'pickup', '1', 'OrderPaymentDue', 'Credit', 'org', 100, 'unpaid', null, 'plan'),
         ('issuing', '{"name":"a"}', 'pickup', '2', 'OrderDelivered', 'Credit', 'org', 100, 'issuing', now(), 'plan'),
         ('unused', '{"name":"a"}', 'pickup', '3', 'OrderDelivered', 'Credit', 'org', 100, 'unused', now(), 'plan'),
         ('used', '{"name":"a"}', 'pickup', '4', 'OrderDelivered', 'Credit', 'org', 100, 'used', now(), 'plan');
       insert into prepaid_purchase (order_id, gift_quantity, issued_at) values ('unpaid', 0, null), ('issuing', 0, null), ('unused', 1, now()), ('used', 0, now());
       insert into prepaid_ticket (id, order_id, type, status) values
         ('1', 'unused', 'paid', 'redeemed'), ('2', 'unused', 'gift', 'unused'), ('3', 'used', 'paid', 'refunded');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只擋已付款且還在發行或還有未使用的券的會員', async () => {
    const deletable = await runInAuthTransaction(db, () =>
      getDeletableUserIds(['none', 'unpaid', 'issuing', 'unused', 'used']),
    );

    expect([...deletable].sort()).toEqual(['none', 'unpaid', 'used']);
  });

  it('回應帶代碼', async () => {
    await expect(
      runInAuthTransaction(db, () => assertUserDeletable('unused')),
    ).rejects.toMatchObject({
      body: { code: 'USER_HAS_UNUSED_PREPAID_TICKETS' },
    });
    await expect(
      runInAuthTransaction(db, () => assertUserDeletable('used')),
    ).resolves.toBeUndefined();
  });
});
