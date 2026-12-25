import { readFileSync } from 'fs';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { CustomerSerialsService } from './customer-serials.service.js';
import { syncCustomerSerials } from './customer-serials.js';

const BACKFILL = readFileSync('./drizzle/0411_customer_serial.sql', 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) => statement.trim())
  .filter((statement) => /^(INSERT|UPDATE)/.test(statement));

describe('顧客序號', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let nextId = 0;

  const addOrder = async (
    userId: string,
    {
      orderStatus = 'OrderDelivered',
      paymentDate = '2026-12-01T02:00:00Z',
      prepaidPlanId = null as string | null,
      sellerId = 'a',
      staffEmployeeId = null as string | null,
    } = {},
  ) => {
    const id = `o${nextId++}`;
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, user_id, prepaid_plan_id, staff_employee_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', $3, 100, $4::timestamptz at time zone 'UTC', $5, $6, $7)`,
      [
        id,
        orderStatus,
        sellerId,
        paymentDate,
        userId,
        prepaidPlanId,
        staffEmployeeId,
      ],
    );
    return id;
  };

  const setStatus = (id: string, status: string) =>
    client.query(`update "order" set order_status = $2 where id = $1`, [
      id,
      status,
    ]);

  const refundInFull = (id: string) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, channel, status) values ($1, $2, 100, 'full', 'manual', 'refunded')`,
      [`r${nextId++}`, id],
    );

  const sync = (userId: string | null, sellerId = 'a') =>
    db.transaction((tx) => syncCustomerSerials(tx, [{ sellerId, userId }]));

  const deliver = async (
    userId: string,
    options?: Parameters<typeof addOrder>[1],
  ) => {
    const id = await addOrder(userId, options);
    await sync(userId, options?.sellerId);
    return id;
  };

  const serials = async (organizationId: string | null) =>
    (
      await client.query<{ serial: number; user_id: string | null }>(
        `select serial, user_id from customer_serial where organization_id is not distinct from $1 order by serial`,
        [organizationId],
      )
    ).rows.map(({ serial, user_id }) => [serial, user_id]);

  beforeAll(async () => {
    client = createPGlite();
    const database = drizzle(client, { schema });
    await migrate(database, { migrationsFolder: './drizzle' });
    db = database as unknown as DrizzleDB;

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('a', 'A', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('b', 'B', 'b', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100);`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `delete from refund; delete from "order"; delete from attendance_employee; delete from customer_serial; delete from "user";`,
    );
    for (const id of ['amy', 'bob', 'cara'])
      await client.query(
        `insert into "user" (id, name, email, first_name) values ($1, $1, $2, $1)`,
        [id, `${id}@example.com`],
      );
    await client.query(
      `insert into attendance_employee (id, organization_id, user_id, hired_at) values ('bob-employee', 'a', 'bob', '2026-01-01')`,
    );
  });

  it('第一次取餐完成時，全品牌與該門市各給一號，再來不重發', async () => {
    await deliver('amy');
    await deliver('bob', { sellerId: 'b' });
    await deliver('bob');
    await deliver('amy');

    await expect(serials(null)).resolves.toEqual([
      [1, 'amy'],
      [2, 'bob'],
    ]);
    await expect(serials('a')).resolves.toEqual([
      [1, 'amy'],
      [2, 'bob'],
    ]);
    await expect(serials('b')).resolves.toEqual([[1, 'bob']]);
    await expect(
      new CustomerSerialsService(db).listMine('bob'),
    ).resolves.toEqual([
      { organization: null, serial: 2, issuedAt: expect.any(Date) as Date },
      {
        organization: { name: 'B', slug: 'b' },
        serial: 1,
        issuedAt: expect.any(Date) as Date,
      },
      {
        organization: { name: 'A', slug: 'a' },
        serial: 2,
        issuedAt: expect.any(Date) as Date,
      },
    ]);
  });

  it('還沒取餐、線上買預購券、員工折扣、停權會員與訪客都不發號', async () => {
    await deliver('amy', { orderStatus: 'OrderPickupAvailable' });
    await deliver('bob', { prepaidPlanId: 'plan' });
    await deliver('bob', { staffEmployeeId: 'bob-employee' });
    await client.query(`update "user" set banned = true where id = 'cara'`);
    await deliver('cara');
    await sync(null);

    await expect(serials(null)).resolves.toEqual([]);
  });

  it('退回或全額退款後沒有其他來店就收回，空號給下一位新顧客', async () => {
    const reverted = await deliver('amy');
    const refunded = await deliver('bob');
    await setStatus(reverted, 'OrderPickupAvailable');
    await sync('amy');
    await expect(serials('a')).resolves.toEqual([
      [1, null],
      [2, 'bob'],
    ]);

    await deliver('cara');
    await setStatus(reverted, 'OrderDelivered');
    await sync('amy');
    await expect(serials(null)).resolves.toEqual([
      [1, 'cara'],
      [2, 'bob'],
      [3, 'amy'],
    ]);

    await refundInFull(refunded);
    await sync('bob');
    await expect(serials('a')).resolves.toEqual([
      [1, 'cara'],
      [2, null],
      [3, 'amy'],
    ]);
  });

  it('還有其他來店時保留；只在該門市沒有來店時，只收回門市的序號', async () => {
    await deliver('amy');
    await deliver('amy', { sellerId: 'b' });
    const reverted = await deliver('amy');
    await setStatus(reverted, 'OrderPickupAvailable');
    await sync('amy');
    await expect(serials('a')).resolves.toEqual([[1, 'amy']]);

    await client.query(
      `update "order" set order_status = 'OrderPickupAvailable' where seller_id = 'a'`,
    );
    await sync('amy');
    await expect(serials('a')).resolves.toEqual([[1, null]]);
    await expect(serials(null)).resolves.toEqual([[1, 'amy']]);
  });

  it('刪除帳號只空出自己的號碼', async () => {
    await deliver('amy');
    await deliver('bob');
    await client.query(`delete from "user" where id = 'amy'`);

    await expect(serials(null)).resolves.toEqual([
      [1, null],
      [2, 'bob'],
    ]);
  });

  it('上線時依第一次來店的時間補發，並讓已公開身分的會員重新同意', async () => {
    await addOrder('bob', { paymentDate: '2026-12-03T02:00:00Z' });
    await addOrder('amy', {
      paymentDate: '2026-12-02T02:00:00Z',
      sellerId: 'b',
    });
    await addOrder('amy', { paymentDate: '2026-12-04T02:00:00Z' });
    await refundInFull(
      await addOrder('cara', { paymentDate: '2026-12-01T02:00:00Z' }),
    );
    await addOrder('cara', {
      paymentDate: '2026-12-01T02:00:00Z',
      prepaidPlanId: 'plan',
    });
    await client.query(
      `update "user" set leaderboard_display = 'name' where id = 'amy'`,
    );

    for (const statement of BACKFILL) await client.exec(statement);

    await expect(serials(null)).resolves.toEqual([
      [1, 'amy'],
      [2, 'bob'],
    ]);
    await expect(serials('a')).resolves.toEqual([
      [1, 'bob'],
      [2, 'amy'],
    ]);
    await expect(serials('b')).resolves.toEqual([[1, 'amy']]);
    const { rows } = await client.query(
      `select leaderboard_display from "user" where id = 'amy'`,
    );
    expect(rows).toEqual([{ leaderboard_display: 'anonymous' }]);
    for (const userId of ['amy', 'bob', 'cara']) await sync(userId);
    await expect(serials(null)).resolves.toHaveLength(2);
  });
});
