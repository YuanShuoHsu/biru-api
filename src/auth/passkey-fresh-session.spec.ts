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

describe('刪除通行金鑰', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;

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

  const cookieOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');

  const signUpWithPasskey = async (name: string) => {
    const email = `${name}@example.com`;
    expect(
      (
        await request('/sign-up/email', {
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
    const cookie = cookieOf(
      await request('/sign-in/email', { email, password: PASSWORD }),
    );
    const passkeyId = `${name}-passkey`;
    await client.query(
      `insert into passkey
         (id, public_key, user_id, credential_id, counter, device_type, backed_up, created_at)
       select $1, 'key', id, $1, 0, 'singleDevice', false, now()
       from "user" where email = $2`,
      [passkeyId, email],
    );

    return { cookie, email, passkeyId };
  };

  const passkeyCount = async (passkeyId: string) =>
    (
      await client.query<{ count: number }>(
        'select count(*)::int as count from passkey where id = $1',
        [passkeyId],
      )
    ).rows[0].count;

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

  it('近期登入的 session 可以刪除', async () => {
    const { cookie, passkeyId } = await signUpWithPasskey('ann');

    const response = await request(
      '/passkey/delete-passkey',
      { id: passkeyId },
      cookie,
    );

    expect(response.status).toBe(200);
    expect(await passkeyCount(passkeyId)).toBe(0);
  });

  it('登入超過一天的 session 要重新登入才能刪除', async () => {
    const { cookie, email, passkeyId } = await signUpWithPasskey('bo');
    await client.query(
      `update session set created_at = now() - interval '2 days'
       where user_id = (select id from "user" where email = $1)`,
      [email],
    );

    const response = await request(
      '/passkey/delete-passkey',
      { id: passkeyId },
      cookie,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'SESSION_NOT_FRESH' });
    expect(await passkeyCount(passkeyId)).toBe(1);
  });
});
