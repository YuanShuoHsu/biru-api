import type { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';

const BASE_URL = 'http://localhost:3001';
const PASSWORD = 'password-1234';

describe('delete user', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  const sendDeleteAccountVerification = vi.fn();

  const request = (path: string, body: unknown, cookie?: string) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: BASE_URL,
              ...(cookie && { cookie }),
            },
            body: JSON.stringify(body),
          }),
        ),
      ),
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      {
        sendVerificationEmail: vi.fn(),
        sendDeleteAccountVerification,
      } as never,
      { issueSignupCoupons: vi.fn() } as never,
      createAuthI18n({ t: () => ({}) } as never),
      {} as never,
      { moderate: async () => 'pending' },
    );
    auth = betterAuth({
      ...options,
      baseURL: BASE_URL,
      database: authDatabase(db),
      rateLimit: { enabled: false },
      secret: 'test-secret-test-secret-test-secret',
    }) as unknown as ReturnType<typeof betterAuth>;
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('刪除帳號的確認連結 1 小時後失效，和信上寫的期限一致', async () => {
    const email = 'ann@example.com';
    const signUp = await request('/sign-up/email', {
      email,
      firstName: 'Ann',
      name: 'Ann',
      password: PASSWORD,
    });
    expect(signUp.status).toBe(200);
    await client.query(
      `update "user" set email_verified = true where email = $1`,
      [email],
    );
    const cookie = (
      await request('/sign-in/email', { email, password: PASSWORD })
    ).headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');

    const response = await request('/delete-user', {}, cookie);

    expect(response.status).toBe(200);
    expect(sendDeleteAccountVerification).toHaveBeenCalledOnce();
    const { rows } = await client.query<{ seconds: number }>(
      `select extract(epoch from expires_at - created_at)::int as seconds
       from verification where identifier like 'delete-account-%'`,
    );
    expect(rows).toEqual([{ seconds: 60 * 60 }]);
  });

  it('會員刪除帳號時立即遮罩已結束訂單的聯絡資料，進行中與發票仍可作廢的訂單留給排程', async () => {
    const signUp = async (email: string) => {
      await request('/sign-up/email', {
        email,
        firstName: 'Bob',
        name: 'Bob',
        password: PASSWORD,
      });
      const {
        rows: [{ id }],
      } = await client.query<{ id: string }>(
        `update "user" set email_verified = true where email = $1 returning id`,
        [email],
      );
      return id;
    };
    const bob = await signUp('bob@example.com');
    const carol = await signUp('carol@example.com');

    const contact = {
      name: '王小明',
      email: 'ming@example.com',
      telephone: '+886912345678',
    };
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, idempotency_fingerprint) values
         ('ended', $1, 'pickup', '1', 'OrderDelivered', 'Cash', 'org', 100, $2, 'hash'),
         ('open', $1, 'pickup', '2', 'OrderProcessing', 'Cash', 'org', 100, $2, null),
         ('voidable', $1, 'pickup', '3', 'OrderDelivered', 'Cash', 'org', 100, $2, null),
         ('other', $1, 'pickup', '4', 'OrderDelivered', 'Cash', 'org', 100, $3, null)`,
      [JSON.stringify(contact), bob, carol],
    );
    await client.exec(
      `insert into invoice (id, order_id, type, status, invoice_date) values
         ('settled', 'ended', 'personal', 'issued', now() - interval '1 year'),
         ('voidable', 'voidable', 'personal', 'issued', now());
       insert into order_review (id, order_id, organization_id, rating, comment, reply, replied_at) values
         ('review-ended', 'ended', 'org', 4, '我是王小明', '謝謝王先生', now()),
         ('review-other', 'other', 'org', 5, '好喝', '謝謝', now());
       insert into audit_log (id, actor_name, actor_email, organization_id, resource, resource_id, action, changes, created_at) values
         ('audit-ended', 'Owner', 'owner@example.com', 'org', 'order', 'ended', 'update', '{"customer":{"before":{"name":"王小明"},"after":{"name":"王大明"}},"orderStatus":{"before":"OrderPickupAvailable","after":"OrderDelivered"}}', now()),
         ('audit-review', 'Owner', 'owner@example.com', 'org', 'orderReview', 'review-ended', 'update', '{"reply":{"before":null,"after":"謝謝王先生"},"repliedBy":{"before":null,"after":"amy"}}', now()),
         ('audit-other', 'Owner', 'owner@example.com', 'org', 'order', 'other', 'update', '{"customer":{"before":{"name":"王小明"},"after":{"name":"王大明"}}}', now());`,
    );

    const cookie = (
      await request('/sign-in/email', {
        email: 'bob@example.com',
        password: PASSWORD,
      })
    ).headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    expect((await request('/delete-user', {}, cookie)).status).toBe(200);
    const {
      rows: [{ token }],
    } = await client.query<{ token: string }>(
      `select substring(identifier from 'delete-account-(.*)') as token
       from verification where value = $1`,
      [bob],
    );

    expect((await request('/delete-user', { token }, cookie)).status).toBe(200);

    const { rows: orders } = await client.query<{
      id: string;
      customer: unknown;
      user_id: string | null;
      idempotency_fingerprint: string | null;
    }>(
      'select id, customer, user_id, idempotency_fingerprint from "order" order by id',
    );
    expect(orders).toEqual([
      {
        id: 'ended',
        customer: { name: '王**' },
        user_id: null,
        idempotency_fingerprint: null,
      },
      {
        id: 'open',
        customer: contact,
        user_id: null,
        idempotency_fingerprint: null,
      },
      {
        id: 'other',
        customer: contact,
        user_id: carol,
        idempotency_fingerprint: null,
      },
      {
        id: 'voidable',
        customer: contact,
        user_id: null,
        idempotency_fingerprint: null,
      },
    ]);
    const { rows: invoices } = await client.query<{
      id: string;
      email: string | null;
    }>('select id, email from invoice order by id');
    expect(invoices).toEqual([
      { id: 'settled', email: 'ming@example.com' },
      { id: 'voidable', email: null },
    ]);
    const { rows: reviews } = await client.query<{
      id: string;
      comment: string | null;
      reply: string | null;
    }>('select id, comment, reply from order_review order by id');
    expect(reviews).toEqual([
      { id: 'review-ended', comment: null, reply: null },
      { id: 'review-other', comment: '好喝', reply: '謝謝' },
    ]);
    const { rows: audits } = await client.query<{
      id: string;
      changes: unknown;
    }>(`select id, changes from audit_log where id like 'audit-%' order by id`);
    expect(audits).toEqual([
      {
        id: 'audit-ended',
        changes: {
          orderStatus: {
            before: 'OrderPickupAvailable',
            after: 'OrderDelivered',
          },
        },
      },
      {
        id: 'audit-other',
        changes: {
          customer: { before: { name: '王小明' }, after: { name: '王大明' } },
        },
      },
      {
        id: 'audit-review',
        changes: { repliedBy: { before: null, after: 'amy' } },
      },
    ]);
  });
});
