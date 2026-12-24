import { PGlite } from '@electric-sql/pglite';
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

describe('新增通行金鑰', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;

  const request = (
    path: string,
    {
      method,
      body,
      cookie,
    }: { method: string; body?: unknown; cookie?: string },
  ) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method,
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

  const signIn = async (
    name: string,
    twoFactorEnabled: boolean,
    loginMethod: string,
  ) => {
    const email = `${name}@example.com`;
    const post = (path: string, body: unknown) =>
      request(path, { method: 'POST', body });
    expect(
      (
        await post('/sign-up/email', {
          email,
          firstName: name,
          name,
          password: PASSWORD,
        })
      ).status,
    ).toBe(200);
    await client.query(
      `update "user" set email_verified = true where email = $1`,
      [email],
    );
    const cookie = (
      await post('/sign-in/email', { email, password: PASSWORD })
    ).headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    await client.query(
      `update "user" set two_factor_enabled = $2 where email = $1`,
      [email, twoFactorEnabled],
    );
    await client.query(
      `update session set login_method = $2
       where user_id = (select id from "user" where email = $1)`,
      [email, loginMethod],
    );

    return cookie;
  };

  const registerOptions = (cookie: string) =>
    request('/passkey/generate-register-options', { method: 'GET', cookie });

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      { sendVerificationEmail: vi.fn(), sendTwoFactorOtp: vi.fn() } as never,
      { issueSignupCoupons: vi.fn() } as never,
      createAuthI18n({ t: () => ({}) } as never),
      {} as never,
      { moderate: async () => 'pending' },
    );
    auth = betterAuth({
      ...options,
      baseURL: BASE_URL,
      database: authDatabase(db),
      secret: 'test-secret-test-secret-test-secret',
      rateLimit: { enabled: false },
    }) as unknown as ReturnType<typeof betterAuth>;
  });

  afterAll(async () => {
    await client.close();
  });

  it.each(['social', 'emailVerification', 'emailOtp'])(
    '啟用兩步驟驗證的帳號以 %s 登入時要先以兩步驟驗證重新登入',
    async (loginMethod) => {
      const response = await registerOptions(
        await signIn(`blocked-${loginMethod}`.toLowerCase(), true, loginMethod),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: 'PASSKEY_REQUIRES_TWO_FACTOR_SIGN_IN',
      });
    },
  );

  it.each([
    ['啟用兩步驟驗證並通過驗證的 session', true, 'twoFactor'],
    ['沒有啟用兩步驟驗證的帳號', false, 'social'],
  ])('%s可以新增', async (_, twoFactorEnabled, loginMethod) => {
    const response = await registerOptions(
      await signIn(
        `allowed-${loginMethod}-${twoFactorEnabled}`.toLowerCase(),
        twoFactorEnabled,
        loginMethod,
      ),
    );

    expect(response.status).toBe(200);
  });

  it('模擬登入的 session 不能新增', async () => {
    const cookie = await signIn('impersonated', false, 'social');
    await client.query(
      `update session set impersonated_by = 'admin'
       where user_id = (select id from "user" where email = 'impersonated@example.com')`,
    );

    const response = await registerOptions(cookie);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'IMPERSONATED_SESSION_CANNOT_ADD_PASSKEY',
    });
  });
});
