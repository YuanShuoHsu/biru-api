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
  const sendVerificationEmail =
    vi.fn<(mail: { user: { email: string }; url: string }) => Promise<void>>();

  const request = (
    path: string,
    { body, method = 'POST' }: { body?: unknown; method?: string },
  ) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(
            path.startsWith('http') ? path : `${BASE_URL}/api/auth${path}`,
            {
              method,
              headers: {
                'content-type': 'application/json',
                cookie,
                origin: BASE_URL,
              },
              body: body ? JSON.stringify(body) : undefined,
            },
          ),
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
      { afterEmailVerification: vi.fn(), sendVerificationEmail } as never,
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

  it('改成新的 email 時重設驗證，並寄驗證信到新信箱', async () => {
    await updateBo({ email: 'Bo.New@example.com' });

    expect(await bo()).toEqual({
      email: 'bo.new@example.com',
      email_verified: false,
    });
    await vi.waitFor(() =>
      expect(sendVerificationEmail).toHaveBeenCalledOnce(),
    );
    expect(sendVerificationEmail.mock.calls[0][0].user.email).toBe(
      'bo.new@example.com',
    );
  });

  it('點驗證信後新信箱算已驗證', async () => {
    await updateBo({ email: 'bo.new@example.com' });
    await vi.waitFor(() => expect(sendVerificationEmail).toHaveBeenCalled());
    const adminCookie = cookie;
    cookie = '';
    await request(sendVerificationEmail.mock.calls[0][0].url, {
      method: 'GET',
    });
    cookie = adminCookie;

    expect((await bo()).email_verified).toBe(true);
  });

  it('送出相同的 email 或只改其他欄位時，不動驗證也不寄信', async () => {
    await updateBo({ email: 'BO@example.com', firstName: 'Bob' });
    await updateBo({ firstName: 'Bo' });

    expect(await bo()).toEqual({
      email: 'bo@example.com',
      email_verified: true,
    });
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('明確指定 emailVerified 時照指定的值', async () => {
    await updateBo({ email: 'bo.new@example.com', emailVerified: true });

    expect((await bo()).email_verified).toBe(true);
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });
});
