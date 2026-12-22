import type { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { passTwoFactor } from '../../test/two-factor-session.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';

const BASE_URL = 'http://localhost:3001';

describe('管理員改會員 email', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let cookie = '';
  let boId: string;
  const sendVerificationEmail = vi.fn();

  const request = (path: string, { body }: { body: unknown }) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie,
              origin: BASE_URL,
            },
            body: JSON.stringify(body),
          }),
        ),
      ),
    );

  const updateBo = async (data: Record<string, unknown>) =>
    expect(
      (await request('/admin/update-user', { body: { userId: boId, data } }))
        .status,
    ).toBe(200);

  const bo = async () =>
    (
      await client.query<{ email: string; email_verified: boolean }>(
        `select email, email_verified from "user" where id = $1`,
        [boId],
      )
    ).rows[0];

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      { sendVerificationEmail } as never,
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

    for (const name of ['Ann', 'Bo'])
      await request('/sign-up/email', {
        body: {
          email: `${name.toLowerCase()}@example.com`,
          firstName: name,
          name,
          password: 'password-1234',
        },
      });
    await client.query(
      `update "user" set role = 'admin', email_verified = true where email = 'ann@example.com'`,
    );
    boId = (
      await client.query<{ id: string }>(
        `select id from "user" where email = 'bo@example.com'`,
      )
    ).rows[0].id;
    cookie = (
      await request('/sign-in/email', {
        body: { email: 'ann@example.com', password: 'password-1234' },
      })
    ).headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    await passTwoFactor(client);
  }, 60_000);

  beforeEach(async () => {
    sendVerificationEmail.mockClear();
    await client.query(
      `update "user" set email = 'bo@example.com', email_verified = true where id = $1`,
      [boId],
    );
  });

  afterAll(async () => {
    await client.close();
  });

  it('改成新的 email 時重設驗證，不寄可直接登入的驗證信', async () => {
    await updateBo({ email: 'Bo.New@example.com' });

    expect(await bo()).toEqual({
      email: 'bo.new@example.com',
      email_verified: false,
    });
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('重設後以密碼登入回 EMAIL_NOT_VERIFIED，讓前端寄驗證信', async () => {
    await updateBo({ email: 'bo.new@example.com' });

    const response = await request('/sign-in/email', {
      body: { email: 'bo.new@example.com', password: 'password-1234' },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
  });

  it('送出相同的 email 或只改其他欄位時，不動驗證', async () => {
    await updateBo({ email: 'BO@example.com', firstName: 'Bob' });
    await updateBo({ firstName: 'Bo' });

    expect(await bo()).toEqual({
      email: 'bo@example.com',
      email_verified: true,
    });
  });

  it('明確指定 emailVerified 時照指定的值', async () => {
    await updateBo({ email: 'bo.new@example.com', emailVerified: true });

    expect((await bo()).email_verified).toBe(true);
  });
});
