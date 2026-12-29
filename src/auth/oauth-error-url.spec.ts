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
const NEXT_URL = 'https://shop.example.com';
const NEXT_ADMIN_URL = 'https://admin.example.com';

describe('Google 登入失敗時導回的頁面', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;

  beforeAll(async () => {
    vi.stubEnv('NEXT_URL', NEXT_URL);
    vi.stubEnv('NEXT_ADMIN_URL', NEXT_ADMIN_URL);
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      {} as never,
      {} as never,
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
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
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

  it.each([
    ['state 已用過或不存在', '?code=code&state=gone', 'state_mismatch'],
    ['沒有 state', '?code=code', 'state_not_found'],
  ])('%s時，回到前台的登入頁', async (_, search, error) => {
    const response = await request(`/callback/google${search}`, {});

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      `${NEXT_URL}/auth/sign-in?oauth=google&error=${error}`,
    );
  });

  const startSignIn = async (errorCallbackURL: string) => {
    const signIn = await request('/sign-in/social', {
      body: {
        provider: 'google',
        callbackURL: `${BASE_URL}/`,
        errorCallbackURL,
      },
    });
    const { url } = (await signIn.json()) as { url: string };

    return {
      state: new URL(url).searchParams.get('state')!,
      cookie: signIn.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; '),
    };
  };

  it('state 還在時，仍回到發起登入的頁面', async () => {
    const errorCallbackURL = `${BASE_URL}/en/auth/sign-in?oauth=google`;
    const { cookie, state } = await startSignIn(errorCallbackURL);

    const response = await request(
      `/callback/google?error=access_denied&state=${state}`,
      { cookie },
    );

    expect(response.headers.get('location')).toBe(
      `${errorCallbackURL}&error=access_denied`,
    );
  });

  it.each([
    ['後台', NEXT_ADMIN_URL],
    ['前台', NEXT_URL],
  ])(
    '從%s登入、停太久讓 state 過期時，回到發起登入的頁面',
    async (_, origin) => {
      const errorCallbackURL = `${origin}/ja/auth/sign-in?redirectTo=%2Forders%3Fpage%3D2&oauth=google`;
      const { cookie, state } = await startSignIn(errorCallbackURL);
      await client.query(
        `update verification set expires_at = now() - interval '1 minute',
       value = jsonb_set(value::jsonb, '{expiresAt}', '0')::text`,
      );
      await request('/callback/google?code=code&state=gone', {});

      const response = await request(
        `/callback/google?code=code&state=${state}`,
        { cookie },
      );

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(
        `${errorCallbackURL}&error=state_mismatch`,
      );
    },
  );
});
