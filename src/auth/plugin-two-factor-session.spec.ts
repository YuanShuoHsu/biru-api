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

describe('需要通過兩步驟驗證的 plugin 端點', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  const cookies: Record<string, string> = {};

  const request = (
    path: string,
    { body, cookie }: { body?: unknown; cookie: string },
  ) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              'content-type': 'application/json',
              origin: BASE_URL,
              cookie,
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
          }),
        ),
      ),
    );

  const codeOf = async (response: Response) =>
    ((await response.json()) as { code?: string } | null)?.code;

  const setLoginMethod = (name: string, loginMethod: string | null) =>
    client.query(
      `update session set login_method = $2
       where user_id = (select id from "user" where email = $1)`,
      [`${name}@example.com`, loginMethod],
    );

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

    for (const name of ['admin', 'owner', 'customer']) {
      const email = `${name}@example.com`;
      const post = (path: string, body: unknown) =>
        runWithAuthHookState(() =>
          runInAuthTransaction(db, () =>
            auth.handler(
              new Request(`${BASE_URL}/api/auth${path}`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  origin: BASE_URL,
                },
                body: JSON.stringify(body),
              }),
            ),
          ),
        );
      await post('/sign-up/email', {
        email,
        firstName: name,
        name,
        password: PASSWORD,
      });
      await client.query(
        `update "user" set email_verified = true, role = $2 where email = $1`,
        [email, name === 'admin' ? 'admin' : 'user'],
      );
      cookies[name] = (
        await post('/sign-in/email', { email, password: PASSWORD })
      ).headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
    }

    await client.query(
      `update "user" set two_factor_enabled = true
       where email in ('admin@example.com', 'owner@example.com')`,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await client.query(
      `insert into member (id, organization_id, user_id, role, joined_as_platform_admin, created_at)
       select 'm-owner', 'biru', id, 'owner', false, now() from "user" where email = 'owner@example.com'`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('平台管理員的 session 沒通過兩步驟驗證時擋下 /admin/*，stop-impersonating 除外', async () => {
    expect(
      await codeOf(
        await request('/admin/list-users', { cookie: cookies.admin }),
      ),
    ).toBe('TWO_FACTOR_REQUIRED');
    expect(
      await codeOf(
        await request('/admin/stop-impersonating', {
          body: {},
          cookie: cookies.admin,
        }),
      ),
    ).not.toBe('TWO_FACTOR_REQUIRED');
  });

  it('門市成員的 session 沒通過兩步驟驗證時擋下寫入與含成員資料的查詢，放行本人的門市清單', async () => {
    const update = await request('/organization/update', {
      body: { organizationId: 'biru', data: { name: 'Biru 2' } },
      cookie: cookies.owner,
    });
    expect(update.status).toBe(403);
    expect(await codeOf(update)).toBe('TWO_FACTOR_REQUIRED');

    expect(
      (await request('/organization/list', { cookie: cookies.owner })).status,
    ).toBe(200);
    expect(
      await codeOf(
        await request(
          '/organization/get-full-organization?organizationSlug=biru',
          { cookie: cookies.owner },
        ),
      ),
    ).toBe('TWO_FACTOR_REQUIRED');
  });

  it('不是平台管理員或成員的使用者照 plugin 原本的錯誤回應', async () => {
    expect(
      await codeOf(
        await request('/admin/list-users', { cookie: cookies.customer }),
      ),
    ).not.toBe('TWO_FACTOR_REQUIRED');
    expect(
      await codeOf(
        await request('/organization/update', {
          body: { organizationId: 'biru', data: { name: 'Biru 2' } },
          cookie: cookies.customer,
        }),
      ),
    ).not.toBe('TWO_FACTOR_REQUIRED');
  });

  it('通過兩步驟驗證後照常呼叫', async () => {
    await setLoginMethod('admin', 'twoFactor');
    await setLoginMethod('owner', 'twoFactor');

    expect(
      (await request('/admin/list-users', { cookie: cookies.admin })).status,
    ).toBe(200);
    expect(
      (
        await request('/organization/update', {
          body: { organizationId: 'biru', data: { name: 'Biru 2' } },
          cookie: cookies.owner,
        })
      ).status,
    ).toBe(200);
  });

  describe.each([
    ['/two-factor/disable', 'INVALID_PASSWORD'],
    ['/two-factor/generate-backup-codes', 'INVALID_PASSWORD'],
    ['/two-factor/get-totp-uri', 'TOTP_NOT_ENABLED'],
  ])('%s', (path, passed) => {
    // 送錯的密碼，通過登入方式的檢查後由 plugin 自己回 passed，不會真的改到設定
    const submit = async (name: string, loginMethod: string | null) => {
      await setLoginMethod(name, loginMethod);

      return codeOf(
        await request(path, {
          body: { password: 'wrong-password' },
          cookie: cookies[name],
        }),
      );
    };

    beforeAll(async () => {
      await client.query(`update "user" set two_factor_enabled = true`);
    });

    it.each(['password', 'social', 'emailVerification', null])(
      '以 %s 登入時一律擋下',
      async (loginMethod) => {
        for (const name of ['admin', 'owner', 'customer'])
          expect(await submit(name, loginMethod)).toBe(
            'TWO_FACTOR_SETTINGS_REQUIRE_TWO_FACTOR_SIGN_IN',
          );
      },
    );

    it('以 Email 驗證碼登入時擋下平台管理員與門市成員，放行一般會員', async () => {
      for (const name of ['admin', 'owner'])
        expect(await submit(name, 'emailOtp')).toBe(
          'TWO_FACTOR_SETTINGS_REQUIRE_TWO_FACTOR_SIGN_IN',
        );
      expect(await submit('customer', 'emailOtp')).toBe(passed);
    });

    it.each(['twoFactor', 'trustedDevice', 'passkey'])(
      '以 %s 登入時放行',
      async (loginMethod) => {
        for (const name of ['admin', 'owner', 'customer'])
          expect(await submit(name, loginMethod)).toBe(passed);
      },
    );

    it('還沒啟用兩步驟驗證的帳號不受影響', async () => {
      await client.query(
        `update "user" set two_factor_enabled = false where email = 'customer@example.com'`,
      );

      expect(await submit('customer', 'password')).not.toBe(
        'TWO_FACTOR_SETTINGS_REQUIRE_TWO_FACTOR_SIGN_IN',
      );
    });
  });
});
