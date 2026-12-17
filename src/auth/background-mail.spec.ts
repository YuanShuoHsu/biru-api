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

describe('帳號信件在背景寄送', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  const neverSent = () => new Promise<void>(() => {});
  const sendVerificationEmail = vi.fn(neverSent);
  const sendResetPassword = vi.fn(neverSent);

  const request = (path: string, body: unknown) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: BASE_URL },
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
      { sendVerificationEmail, sendResetPassword } as never,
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

  it('SMTP 沒有回應時，註冊與忘記密碼仍立即回應', async () => {
    const signUp = await request('/sign-up/email', {
      email: 'amy@example.com',
      firstName: 'Amy',
      name: 'Amy',
      password: 'password-1234',
    });
    const reset = await request('/request-password-reset', {
      email: 'amy@example.com',
      redirectTo: '/auth/reset-password',
    });

    expect(signUp.status).toBe(200);
    expect(sendVerificationEmail).toHaveBeenCalledOnce();
    expect(reset.status).toBe(200);
    expect(sendResetPassword).toHaveBeenCalledOnce();
  }, 10_000);
});
