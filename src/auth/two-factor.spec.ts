import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { totpOf } from '../../test/totp.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import { PRODUCT_NAME } from '../common/constants/product.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';

const BASE_URL = 'http://localhost:3001';
const PASSWORD = 'password-1234';

describe('two-factor plugin', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let rateLimitedAuth: ReturnType<typeof betterAuth>;
  const sendTwoFactorOtp = vi.fn();

  const request = (
    path: string,
    body: unknown,
    cookie?: string,
    instance = auth,
  ) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        instance.handler(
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

  const signUpAndIn = async (name: string) => {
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

    return cookieOf(
      await request('/sign-in/email', { email, password: PASSWORD }),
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
    const testOptions = {
      ...options,
      baseURL: BASE_URL,
      database: authDatabase(db),
      secret: 'test-secret-test-secret-test-secret',
    };
    auth = betterAuth({
      ...testOptions,
      rateLimit: { enabled: false },
    }) as unknown as ReturnType<typeof betterAuth>;
    rateLimitedAuth = betterAuth(testOptions) as unknown as ReturnType<
      typeof betterAuth
    >;
  });

  afterAll(async () => {
    await client.close();
  });

  it('驗證器 App 顯示產品名稱，設定金鑰與備用碼存進 two_factor', async () => {
    const cookie = await signUpAndIn('ann');

    const response = await request(
      '/two-factor/enable',
      { password: PASSWORD },
      cookie,
    );

    expect(response.status).toBe(200);
    const { totpURI, backupCodes } = (await response.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    expect(new URL(totpURI).searchParams.get('issuer')).toBe(PRODUCT_NAME);
    expect(backupCodes).toHaveLength(10);
    const { rows } = await client.query<{ verified: boolean }>(
      `select verified from two_factor
       where user_id = (select id from "user" where email = 'ann@example.com')`,
    );
    expect(rows).toEqual([{ verified: false }]);
  });

  it('不能只用 Email 驗證碼啟用，否則帳號沒有備用碼', async () => {
    const cookie = await signUpAndIn('eli');

    const response = await request(
      '/two-factor/enable',
      { password: PASSWORD, method: 'otp' },
      cookie,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'OTP_NOT_CONFIGURED',
    });
    const { rows } = await client.query(
      `select two_factor_enabled from "user" where email = 'eli@example.com'`,
    );
    expect(rows).toEqual([{ two_factor_enabled: false }]);
  });

  it('還沒啟用兩步驟驗證的 session 不能用 Email 驗證碼直接啟用，要走 /two-factor/enable 輸入密碼', async () => {
    const cookie = await signUpAndIn('dee');
    sendTwoFactorOtp.mockClear();

    const sent = await request('/two-factor/send-otp', {}, cookie);

    expect(sent.status).toBe(400);
    expect(await sent.json()).toMatchObject({
      code: 'TWO_FACTOR_NOT_ENABLED',
    });
    expect(sendTwoFactorOtp).not.toHaveBeenCalled();

    await client.query(
      `insert into verification (id, identifier, value, expires_at, created_at, updated_at)
       select 'dee-otp', '2fa-otp-' || s.user_id || '!' || s.id, '123456:0',
              now() + interval '3 minutes', now(), now()
       from session s join "user" u on u.id = s.user_id
       where u.email = 'dee@example.com'`,
    );
    const verified = await request(
      '/two-factor/verify-otp',
      { code: '123456' },
      cookie,
    );

    expect(verified.status).toBe(400);
    expect(await verified.json()).toMatchObject({
      code: 'TWO_FACTOR_NOT_ENABLED',
    });
    const { rows } = await client.query(
      `select two_factor_enabled from "user" where email = 'dee@example.com'`,
    );
    expect(rows).toEqual([{ two_factor_enabled: false }]);
  });

  it('沒有啟用兩步驟驗證的帳號不能要求第二步，也不會被登出', async () => {
    const cookie = await signUpAndIn('fay');

    const response = await request('/two-factor/challenge', {}, cookie);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'TWO_FACTOR_NOT_ENABLED',
    });
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  describe('平台管理員登入的第二步', () => {
    const email = 'root@example.com';
    let backupCodes: string[];
    let secret: string;

    const passSecondStep = async (
      path: string,
      codeOf: () => string | Promise<string>,
    ) => {
      const signIn = await request('/sign-in/email', {
        email,
        password: PASSWORD,
      });
      expect(await signIn.json()).toMatchObject({ twoFactorRedirect: true });
      const pending = cookieOf(signIn);
      if (path === '/two-factor/verify-otp')
        await request('/two-factor/send-otp', {}, pending);
      const verified = await request(path, { code: await codeOf() }, pending);
      expect(verified.status).toBe(200);
      return cookieOf(verified);
    };

    const listUsers = (cookie: string) =>
      runWithAuthHookState(() =>
        runInAuthTransaction(db, () =>
          auth.handler(
            new Request(`${BASE_URL}/api/auth/admin/list-users`, {
              headers: { cookie, origin: BASE_URL },
            }),
          ),
        ),
      );

    beforeAll(async () => {
      const cookie = await signUpAndIn('root');
      const enabled = (await (
        await request('/two-factor/enable', { password: PASSWORD }, cookie)
      ).json()) as { backupCodes: string[]; totpURI: string };
      backupCodes = enabled.backupCodes;
      secret = new URL(enabled.totpURI).searchParams.get('secret')!;
      expect(
        (
          await request(
            '/two-factor/verify-totp',
            { code: totpOf(secret) },
            cookie,
          )
        ).status,
      ).toBe(200);
      await client.query(`update "user" set role = 'admin' where email = $1`, [
        email,
      ]);
    });

    it('驗證器 App 可以進後台', async () => {
      const cookie = await passSecondStep('/two-factor/verify-totp', () =>
        totpOf(secret),
      );

      expect((await listUsers(cookie)).status).toBe(200);
    });

    it('備用碼可以進後台，用過就失效', async () => {
      const cookie = await passSecondStep(
        '/two-factor/verify-backup-code',
        () => backupCodes[0],
      );

      expect((await listUsers(cookie)).status).toBe(200);

      const signIn = await request('/sign-in/email', {
        email,
        password: PASSWORD,
      });
      const reused = await request(
        '/two-factor/verify-backup-code',
        { code: backupCodes[0] },
        cookieOf(signIn),
      );
      expect(reused.status).toBe(401);
    });

    it('Email 驗證碼登得進去，但進不了後台', async () => {
      sendTwoFactorOtp.mockClear();
      const cookie = await passSecondStep(
        '/two-factor/verify-otp',
        () => (sendTwoFactorOtp.mock.calls[0][0] as { otp: string }).otp,
      );

      const response = await listUsers(cookie);

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: 'TWO_FACTOR_REQUIRED',
      });
    });

    describe('已經用 Google 登入時', () => {
      const cookiesOf = (header: string) =>
        new Map(
          header
            .split('; ')
            .map((value) => [value.split('=')[0], value] as const)
            .filter(([name]) => name),
        );

      // 和瀏覽器一樣，把回應的 cookie 蓋在原有的上面
      const merge = (cookie: string, response: Response) =>
        [
          ...new Map([
            ...cookiesOf(cookie),
            ...cookiesOf(cookieOf(response)),
          ]).values(),
        ]
          .filter((value) => !value.endsWith('='))
          .join('; ');

      const signInWithGoogle = async () => {
        const cookie = await passSecondStep('/two-factor/verify-totp', () =>
          totpOf(secret),
        );
        await client.query(
          `update session set login_method = 'social'
           where user_id = (select id from "user" where email = $1)`,
          [email],
        );

        return cookie;
      };

      const loginMethods = async () =>
        (
          await client.query<{ login_method: string }>(
            `select login_method from session
             where user_id = (select id from "user" where email = $1)`,
            [email],
          )
        ).rows.map((row) => row.login_method);

      const lockout = async () =>
        (
          await client.query(
            `select failed_verification_count, locked_until is not null as locked
             from two_factor
             where user_id = (select id from "user" where email = $1)`,
            [email],
          )
        ).rows[0];

      beforeEach(async () => {
        await client.query(
          `delete from session where user_id = (select id from "user" where email = $1)`,
          [email],
        );
      });

      afterEach(async () => {
        await client.query(
          `update two_factor set failed_verification_count = 0, locked_until = null`,
        );
      });

      it.each([
        ['驗證器 App', '/two-factor/verify-totp', () => totpOf(secret)],
        ['備用碼', '/two-factor/verify-backup-code', () => backupCodes[1]],
      ])(
        '輸入%s後可以進後台，並換掉原本的 session',
        async (_, path, codeOf) => {
          const google = await signInWithGoogle();
          expect((await listUsers(google)).status).toBe(403);

          const challenged = await request('/two-factor/challenge', {}, google);
          expect(challenged.status).toBe(200);
          const pending = merge(google, challenged);
          expect((await listUsers(pending)).status).toBe(401);

          const verified = await request(path, { code: codeOf() }, pending);

          expect(verified.status).toBe(200);
          expect((await listUsers(merge(pending, verified))).status).toBe(200);
          expect(await loginMethods()).toEqual(['twoFactor']);
        },
      );

      it('輸入錯誤會累計次數並鎖定帳號', async () => {
        const google = await signInWithGoogle();
        const pending = merge(
          google,
          await request('/two-factor/challenge', {}, google),
        );
        await client.query(
          `update two_factor set failed_verification_count = 9`,
        );

        const wrong = await request(
          '/two-factor/verify-totp',
          { code: 'wrong!' },
          pending,
        );
        expect(wrong.status).toBe(401);
        expect(await lockout()).toEqual({
          failed_verification_count: 10,
          locked: true,
        });

        const locked = await request(
          '/two-factor/verify-totp',
          { code: totpOf(secret) },
          pending,
        );
        expect(await locked.json()).toMatchObject({
          code: 'ACCOUNT_TEMPORARILY_LOCKED',
        });
      });

      it.each([
        ['/two-factor/verify-totp', () => totpOf(secret)],
        ['/two-factor/verify-backup-code', () => backupCodes[2]],
      ])('沒有先發出挑戰時，不能用 %s 猜驗證碼', async (path, codeOf) => {
        const google = await signInWithGoogle();

        const response = await request(path, { code: codeOf() }, google);

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({
          code: 'INVALID_TWO_FACTOR_COOKIE',
        });
        expect(await loginMethods()).toEqual(['social']);
      });

      it('Email 驗證碼還是進不了後台', async () => {
        const google = await signInWithGoogle();
        const pending = merge(
          google,
          await request('/two-factor/challenge', {}, google),
        );
        sendTwoFactorOtp.mockClear();
        await request('/two-factor/send-otp', {}, pending);
        const { otp } = sendTwoFactorOtp.mock.calls[0][0] as { otp: string };

        const verified = await request(
          '/two-factor/verify-otp',
          { code: otp },
          pending,
        );

        expect(verified.status).toBe(200);
        expect((await listUsers(merge(pending, verified))).status).toBe(403);
      });
    });
  });

  describe('Email 驗證碼', () => {
    let twoFactorCookie: string;

    beforeAll(async () => {
      const cookie = await signUpAndIn('bo');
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
      await client.query(
        `update "user" set lang = 'ja' where email = 'bo@example.com'`,
      );

      const signIn = await request('/sign-in/email', {
        email: 'bo@example.com',
        password: PASSWORD,
      });
      expect(await signIn.json()).toMatchObject({ twoFactorRedirect: true });
      twoFactorCookie = cookieOf(signIn);
    });

    it('寄信交給 sendTwoFactorOtp，收件人帶著自己的語系', async () => {
      sendTwoFactorOtp.mockClear();

      const response = await request(
        '/two-factor/send-otp',
        {},
        twoFactorCookie,
      );

      expect(response.status).toBe(200);
      expect(sendTwoFactorOtp).toHaveBeenCalledExactlyOnceWith(
        {
          user: expect.objectContaining({
            email: 'bo@example.com',
            lang: 'ja',
          }),
          otp: expect.stringMatching(/^\d{6}$/),
        },
        expect.any(Request),
      );
    });

    it('同一瀏覽器再用密碼登入、停在兩步驟驗證時，不換掉已登入的 session', async () => {
      const signIn = await request('/sign-in/email', {
        email: 'bo@example.com',
        password: PASSWORD,
      });
      const challenge = cookieOf(signIn);
      sendTwoFactorOtp.mockClear();
      await request('/two-factor/send-otp', {}, challenge);
      const [[{ otp }]] = sendTwoFactorOtp.mock.calls as [[{ otp: string }]];
      const verified = await request(
        '/two-factor/verify-otp',
        { code: otp },
        challenge,
      );
      expect(verified.status).toBe(200);
      const { token } = (await verified.json()) as { token: string };
      const signedIn = verified.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .filter((value) => !value.endsWith('='))
        .join('; ');
      expect(signedIn).toContain('_multi-');

      const again = await request(
        '/sign-in/email',
        { email: 'bo@example.com', password: PASSWORD },
        signedIn,
      );

      expect(await again.json()).toMatchObject({ twoFactorRedirect: true });
      expect(
        again.headers
          .getSetCookie()
          .filter((value) => value.includes('_multi-')),
      ).toEqual([]);
      const { rows } = await client.query(
        `select 1 from session where token = $1`,
        [token],
      );
      expect(rows).toHaveLength(1);
    });

    it('每 60 秒最多寄 3 次，第 4 次起回 429', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const send = async () =>
          (
            await request(
              '/two-factor/send-otp',
              {},
              twoFactorCookie,
              rateLimitedAuth,
            )
          ).status;

        const statuses = [
          await send(),
          await send(),
          await send(),
          await send(),
        ];
        vi.setSystemTime(Date.now() + 11_000);
        statuses.push(await send());

        expect(statuses).toEqual([200, 200, 200, 429, 429]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
