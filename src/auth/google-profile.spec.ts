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

describe('Google 個人資料沒有 given_name', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let profile: Record<string, unknown>;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      { sendVerificationEmail: vi.fn() } as never,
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
      socialProviders: {
        google: {
          ...options.socialProviders.google,
          clientId: 'client-id',
          clientSecret: 'client-secret',
        },
      },
    }) as unknown as ReturnType<typeof betterAuth>;

    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      String(input instanceof Request ? input.url : input).startsWith(
        'https://oauth2.googleapis.com/token',
      )
        ? Promise.resolve(
            Response.json({
              access_token: 'access-token',
              expires_in: 3600,
              // getUserInfo 只 decode 不驗簽，走真的 mapProfileToUser
              id_token: [{ alg: 'RS256', typ: 'JWT' }, profile]
                .map((part) =>
                  Buffer.from(JSON.stringify(part)).toString('base64url'),
                )
                .concat('signature')
                .join('.'),
              token_type: 'Bearer',
            }),
          )
        : realFetch(input, init),
    );
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await client.close();
  });

  const request = (path: string, init: { body?: unknown; cookie?: string }) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: init.body ? 'POST' : 'GET',
            headers: {
              'content-type': 'application/json',
              origin: BASE_URL,
              ...(init.cookie && { cookie: init.cookie }),
            },
            body: init.body ? JSON.stringify(init.body) : undefined,
          }),
        ),
      ),
    );

  const signInWithGoogle = async (email: string) => {
    profile = { sub: email, email, email_verified: true, name: 'Ann Lee' };

    const signIn = await request('/sign-in/social', {
      body: { provider: 'google', callbackURL: `${BASE_URL}/` },
    });
    const { url } = (await signIn.json()) as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    const cookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');

    const callback = await request(
      `/callback/google?code=code&state=${state}`,
      { cookie },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe(`${BASE_URL}/`);
  };

  const namesOf = async (email: string) => {
    const { rows } = await client.query<{
      first_name: string;
      last_name: string | null;
    }>('select first_name, last_name from "user" where email = $1', [email]);

    return rows[0];
  };

  it('註冊時用 name 當名字，不被名字必填擋下', async () => {
    await signInWithGoogle('ann@example.com');

    expect(await namesOf('ann@example.com')).toEqual({
      first_name: 'Ann Lee',
      last_name: null,
    });
  });

  it('連結既有帳號時保留會員自己填的姓名', async () => {
    const signUp = await request('/sign-up/email', {
      body: {
        email: 'bo@example.com',
        firstName: 'Bo',
        lastName: 'Chen',
        name: 'Bo',
        password: 'password-1234',
      },
    });
    expect(signUp.status).toBe(200);
    await client.query(
      'update "user" set email_verified = true where email = $1',
      ['bo@example.com'],
    );

    await signInWithGoogle('bo@example.com');

    expect(await namesOf('bo@example.com')).toEqual({
      first_name: 'Bo',
      last_name: 'Chen',
    });
  });
});
