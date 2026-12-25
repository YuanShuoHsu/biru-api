import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { totpOf } from '../../test/totp.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';
import { hasTwoFactorSession, loginMethodOf } from './login-method.js';

const BASE_URL = 'http://localhost:3001';
const PASSWORD = 'password-1234';

describe('session 記錄登入方式', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  const sendTwoFactorOtp = vi.fn();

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
      .filter((value) => !value.endsWith('='))
      .join('; ');

  const signUp = async (name: string) => {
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

    return email;
  };

  const loginMethods = async (email: string) =>
    (
      await client.query<{ login_method: string | null }>(
        `select login_method from session
         where user_id = (select id from "user" where email = $1)
         order by created_at`,
        [email],
      )
    ).rows.map((row) => row.login_method);

  const enableTwoFactor = async (cookie: string) => {
    const { backupCodes, totpURI } = (await (
      await request('/two-factor/enable', { password: PASSWORD }, cookie)
    ).json()) as { backupCodes: string[]; totpURI: string };
    const response = await request(
      '/two-factor/verify-totp',
      { code: totpOf(new URL(totpURI).searchParams.get('secret')!) },
      cookie,
    );
    expect(response.status).toBe(200);

    return backupCodes;
  };

  const signInOnTrustedDevice = async (email: string, verified: Response) =>
    request(
      '/sign-in/email',
      { email, password: PASSWORD },
      cookieOf(verified)
        .split('; ')
        .filter((value) => value.includes('trust_device'))
        .join('; '),
    );

  const verifyOtp = async (challenge: string, trustDevice: boolean) => {
    sendTwoFactorOtp.mockClear();
    await request('/two-factor/send-otp', {}, challenge);
    const [[{ otp }]] = sendTwoFactorOtp.mock.calls as [[{ otp: string }]];

    return request(
      '/two-factor/verify-otp',
      { code: otp, trustDevice },
      challenge,
    );
  };

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      { sendVerificationEmail: vi.fn(), sendTwoFactorOtp } as never,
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

  it('密碼登入記為 password，啟用兩步驟驗證換發的 session 沿用它', async () => {
    const email = await signUp('ann');
    const cookie = cookieOf(
      await request('/sign-in/email', { email, password: PASSWORD }),
    );
    expect(await loginMethods(email)).toEqual(['password']);

    await enableTwoFactor(cookie);

    expect(await loginMethods(email)).toEqual(['password']);
  });

  it('通過兩步驟驗證記為 twoFactor，之後在信任裝置上用密碼登入記為 trustedDevice', async () => {
    const email = await signUp('bo');
    const cookie = cookieOf(
      await request('/sign-in/email', { email, password: PASSWORD }),
    );
    const [code] = await enableTwoFactor(cookie);
    await client.query(
      `delete from session where user_id = (select id from "user" where email = $1)`,
      [email],
    );

    const verified = await request(
      '/two-factor/verify-backup-code',
      { code, trustDevice: true },
      cookieOf(await request('/sign-in/email', { email, password: PASSWORD })),
    );
    expect(verified.status).toBe(200);
    expect(await loginMethods(email)).toEqual(['twoFactor']);

    const trusted = await signInOnTrustedDevice(email, verified);
    expect(await trusted.json()).not.toHaveProperty('twoFactorRedirect');

    expect(await loginMethods(email)).toEqual(['twoFactor', 'trustedDevice']);
  });

  it('Email 驗證碼記為 emailOtp，要求信任裝置也不建立信任', async () => {
    const email = await signUp('hal');
    await enableTwoFactor(
      cookieOf(await request('/sign-in/email', { email, password: PASSWORD })),
    );
    await client.query(
      `delete from session where user_id = (select id from "user" where email = $1)`,
      [email],
    );

    const verified = await verifyOtp(
      cookieOf(await request('/sign-in/email', { email, password: PASSWORD })),
      true,
    );

    expect(verified.status).toBe(200);
    expect(await loginMethods(email)).toEqual(['emailOtp']);
    expect(cookieOf(verified)).not.toContain('trust_device');
    const { rows } = await client.query(
      `select 1 from verification
       where identifier like 'trust-device-%'
         and value = (select id from "user" where email = $1)`,
      [email],
    );
    expect(rows).toEqual([]);
    const again = await signInOnTrustedDevice(email, verified);
    expect(await again.json()).toMatchObject({ twoFactorRedirect: true });
  });

  it('帶 session 驗證 TOTP 啟用兩步驟驗證時，沿用原本的登入方式', async () => {
    const email = await signUp('cy');
    const cookie = cookieOf(
      await request('/sign-in/email', { email, password: PASSWORD }),
    );
    await client.query(
      `update session set login_method = 'social'
       where user_id = (select id from "user" where email = $1)`,
      [email],
    );
    const { totpURI } = (await (
      await request('/two-factor/enable', { password: PASSWORD }, cookie)
    ).json()) as { totpURI: string };

    expect(
      (
        await request(
          '/two-factor/verify-totp',
          { code: totpOf(new URL(totpURI).searchParams.get('secret')!) },
          cookie,
        )
      ).status,
    ).toBe(200);

    expect(await loginMethods(email)).toEqual(['social']);
  });

  it('模擬登入的 session 沿用平台管理員通過兩步驟驗證的登入方式，停止模擬不受影響', async () => {
    const adminEmail = await signUp('dee');
    await client.query(`update "user" set role = 'admin' where email = $1`, [
      adminEmail,
    ]);
    const [code] = await enableTwoFactor(
      cookieOf(
        await request('/sign-in/email', {
          email: adminEmail,
          password: PASSWORD,
        }),
      ),
    );
    const adminCookie = cookieOf(
      await request(
        '/two-factor/verify-backup-code',
        { code },
        cookieOf(
          await request('/sign-in/email', {
            email: adminEmail,
            password: PASSWORD,
          }),
        ),
      ),
    );
    const memberEmail = await signUp('eve');
    const {
      rows: [{ id: memberId }],
    } = await client.query<{ id: string }>(
      `select id from "user" where email = $1`,
      [memberEmail],
    );

    const impersonated = await request(
      '/admin/impersonate-user',
      { userId: memberId },
      adminCookie,
    );
    expect(impersonated.status).toBe(200);
    expect(await loginMethods(memberEmail)).toEqual(['twoFactor']);

    const stopped = await request(
      '/admin/stop-impersonating',
      {},
      cookieOf(impersonated),
    );
    expect(stopped.status).toBe(200);
  });

  it('沒通過兩步驟驗證的平台管理員不能模擬登入', async () => {
    const adminEmail = await signUp('fay');
    await client.query(`update "user" set role = 'admin' where email = $1`, [
      adminEmail,
    ]);
    const memberEmail = await signUp('gus');
    const {
      rows: [{ id: memberId }],
    } = await client.query<{ id: string }>(
      `select id from "user" where email = $1`,
      [memberEmail],
    );

    const response = await request(
      '/admin/impersonate-user',
      { userId: memberId },
      cookieOf(
        await request('/sign-in/email', {
          email: adminEmail,
          password: PASSWORD,
        }),
      ),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'TWO_FACTOR_REQUIRED',
    });
    expect(await loginMethods(memberEmail)).toEqual([]);
  });

  it.each([
    ['/callback/google', 'social'],
    ['/sign-in/social', 'social'],
    ['/passkey/verify-authentication', 'passkey'],
    ['/two-factor/verify-otp', 'emailOtp'],
    ['/two-factor/verify-totp', 'twoFactor'],
    ['/two-factor/verify-backup-code', 'twoFactor'],
    ['/verify-email', 'emailVerification'],
  ])('%s 記為 %s', async (path, method) => {
    expect(await loginMethodOf({ path }, 'unused')).toBe(method);
  });

  it.each([
    '/change-password',
    '/two-factor/disable',
    '/admin/impersonate-user',
  ])('%s 不是登入，不決定登入方式', async (path) => {
    expect(await loginMethodOf({ path }, 'unused')).toBeUndefined();
  });
});

describe('hasTwoFactorSession', () => {
  it.each([
    ['twoFactor', true],
    ['passkey', true],
    ['emailOtp', false],
    ['password', false],
    ['social', false],
    [null, false],
  ] as const)(
    '模擬 session 以 %s 發起時不看被模擬者是否啟用：%s',
    (loginMethod, expected) => {
      expect(
        hasTwoFactorSession({
          user: { twoFactorEnabled: false },
          session: { loginMethod, impersonatedBy: 'admin' },
        }),
      ).toBe(expected);
    },
  );

  it('一般 session 仍要求帳號啟用兩步驟驗證', () => {
    expect(
      hasTwoFactorSession({
        user: { twoFactorEnabled: false },
        session: { loginMethod: 'twoFactor', impersonatedBy: null },
      }),
    ).toBe(false);
  });
});
