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
const EMAIL = 'ann@example.com';
const OLD_PASSWORD = 'password-1234';
const NEW_PASSWORD = 'password-5678';

describe('reset password', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  const sendResetPassword = vi.fn();

  const request = (path: string, body?: unknown, cookie?: string) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: body ? 'POST' : 'GET',
            headers: {
              'content-type': 'application/json',
              origin: BASE_URL,
              ...(cookie && { cookie }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
          }),
        ),
      ),
    );

  const signIn = (password: string) =>
    request('/sign-in/email', { email: EMAIL, password });

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      {
        onPasswordReset: vi.fn(),
        sendResetPassword,
        sendVerificationEmail: vi.fn(),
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

  it('用信中連結重設密碼後，已登入的裝置全部登出，只有新密碼能登入', async () => {
    await request('/sign-up/email', {
      email: EMAIL,
      firstName: 'Ann',
      name: 'Ann',
      password: OLD_PASSWORD,
    });
    await client.query(
      `update "user" set email_verified = true where email = $1`,
      [EMAIL],
    );
    const cookie = (await signIn(OLD_PASSWORD)).headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const getSession = async () =>
      (await request('/get-session', undefined, cookie)).json();
    expect(await getSession()).toMatchObject({ user: { email: EMAIL } });

    await request('/request-password-reset', { email: EMAIL });
    await vi.waitFor(() => expect(sendResetPassword).toHaveBeenCalledOnce());
    const [[{ token }]] = sendResetPassword.mock.calls as [[{ token: string }]];
    const reset = await request('/reset-password', {
      newPassword: NEW_PASSWORD,
      token,
    });

    expect(reset.status).toBe(200);
    expect(await getSession()).toBeNull();
    expect((await signIn(OLD_PASSWORD)).status).toBe(401);
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
  });
});
