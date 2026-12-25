import type { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';
import { LinkProvidersController } from './link-providers.controller.js';

const BASE_URL = 'http://localhost:3001';
const NEXT_URL = 'https://shop.example.com';
const SETTINGS = `${NEXT_URL}/zh-TW/auth/settings`;
const PASSWORD = 'password-1234';

describe('連結 LINE 確認新客資格', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let lineUserId: string;
  const issueSignupCoupons = vi.fn();

  beforeAll(async () => {
    vi.stubEnv('NEXT_URL', NEXT_URL);
    vi.stubEnv('LINE_CLIENT_ID', 'line-client-id');
    vi.stubEnv('LINE_CLIENT_SECRET', 'line-client-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      { sendVerificationEmail: vi.fn() } as never,
      { issueSignupCoupons } as never,
      createAuthI18n({ t: () => ({}) } as never),
      new FakeImageStorageService(),
      { moderate: async () => 'pending' },
    );
    auth = betterAuth({
      ...options,
      baseURL: BASE_URL,
      database: authDatabase(db),
      rateLimit: { enabled: false },
      secret: 'test-secret-test-secret-test-secret',
    }) as unknown as ReturnType<typeof betterAuth>;

    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      String(input instanceof Request ? input.url : input).startsWith(
        'https://api.line.me/oauth2/v2.1/token',
      )
        ? Promise.resolve(
            Response.json({
              access_token: 'access-token',
              expires_in: 2592000,
              id_token: [
                { alg: 'HS256', typ: 'JWT' },
                {
                  iss: 'https://access.line.me',
                  sub: lineUserId,
                  aud: 'line-client-id',
                },
              ]
                .map((part) =>
                  Buffer.from(JSON.stringify(part)).toString('base64url'),
                )
                .concat('signature')
                .join('.'),
              scope: 'openid',
              token_type: 'Bearer',
            }),
          )
        : realFetch(input, init),
    );
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(() => {
    issueSignupCoupons.mockClear();
  });

  const request = (
    path: string,
    init: { body?: unknown; cookie?: string } = {},
  ) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: init.body ? 'POST' : 'GET',
            headers: {
              'content-type': 'application/json',
              origin: NEXT_URL,
              ...(init.cookie && { cookie: init.cookie }),
            },
            body: init.body ? JSON.stringify(init.body) : undefined,
          }),
        ),
      ),
    );

  const cookiesOf = (response: Response, existing = '') =>
    [
      existing,
      ...response.headers.getSetCookie().map((value) => value.split(';')[0]),
    ]
      .filter(Boolean)
      .join('; ');

  const signUpAndIn = async (name: string) => {
    const email = `${name}@example.com`;
    const signUp = await request('/sign-up/email', {
      body: {
        email,
        firstName: 'Ann',
        lastName: 'Lee',
        name: 'Ann Lee',
        password: PASSWORD,
      },
    });
    expect(signUp.status).toBe(200);
    await client.query(
      'update "user" set email_verified = true where email = $1',
      [email],
    );

    return cookiesOf(
      await request('/sign-in/email', { body: { email, password: PASSWORD } }),
    );
  };

  const finish = async (start: Response, cookie: string) => {
    const { url } = (await start.json()) as { url: string };
    const authorization = new URL(url);

    const callback = await request(
      `/callback/line?code=code&state=${authorization.searchParams.get('state')}`,
      { cookie: cookiesOf(start, cookie) },
    );
    expect(callback.status).toBe(302);

    return { authorization, location: callback.headers.get('location') };
  };

  const linkLine = async (cookie: string, sub: string) => {
    lineUserId = sub;

    return finish(
      await request('/link-social', {
        body: {
          provider: 'line',
          callbackURL: SETTINGS,
          errorCallbackURL: `${SETTINGS}?oauth=line`,
        },
        cookie,
      }),
      cookie,
    );
  };

  const userOf = async (email: string) =>
    (
      await client.query<{ id: string }>(
        'select id, name, first_name, last_name, image, email from "user" where email = $1',
        [email],
      )
    ).rows[0];

  const accountsOf = async (email: string) =>
    (
      await client.query<{
        id: string;
        account_id: string;
        provider_id: string;
      }>(
        `select a.id, a.account_id, a.provider_id from account a
         join "user" u on u.id = a.user_id
         where u.email = $1 order by a.provider_id`,
        [email],
      )
    ).rows;

  it('只要求使用者代碼，會員資料不變，連結後發註冊禮', async () => {
    const cookie = await signUpAndIn('ann');
    const before = await userOf('ann@example.com');

    const { authorization, location } = await linkLine(cookie, 'U-ann');

    expect(authorization.origin).toBe('https://access.line.me');
    expect(authorization.searchParams.get('scope')).toBe('openid');
    expect(location).toBe(SETTINGS);
    expect(await userOf('ann@example.com')).toEqual(before);
    expect(await accountsOf('ann@example.com')).toMatchObject([
      { provider_id: 'credential' },
      { account_id: 'U-ann', provider_id: 'line' },
    ]);
    expect(issueSignupCoupons.mock.calls).toEqual([[before.id]]);
  });

  it('同一個 LINE 不能連到第二個會員帳號', async () => {
    const cookie = await signUpAndIn('bo');

    const { location } = await linkLine(cookie, 'U-ann');

    expect(new URL(location!).searchParams.get('error')).toBe(
      'account_already_linked_to_different_user',
    );
    expect(await accountsOf('bo@example.com')).toHaveLength(1);
    expect(issueSignupCoupons).not.toHaveBeenCalled();
  });

  it.each(['U-ann', 'U-stranger'])(
    '不能用 LINE 登入或註冊（%s）',
    async (sub) => {
      lineUserId = sub;
      const usersBefore = (await client.query('select id from "user"')).rows;

      const { location } = await finish(
        await request('/sign-in/social', {
          body: {
            provider: 'line',
            callbackURL: `${NEXT_URL}/`,
            errorCallbackURL: `${NEXT_URL}/auth/sign-in`,
          },
        }),
        '',
      );

      expect(new URL(location!).searchParams.get('error')).toBe(
        'email_not_found',
      );
      expect((await client.query('select id from "user"')).rows).toEqual(
        usersBefore,
      );
    },
  );

  it('可以解除 LINE，但不能解除最後一個能登入的帳號', async () => {
    const cookie = await signUpAndIn('cy');
    await linkLine(cookie, 'U-cy');
    const [credential, line] = await accountsOf('cy@example.com');

    const refused = await request('/unlink-account', {
      body: { accountId: credential.id },
      cookie,
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      code: 'FAILED_TO_UNLINK_LAST_ACCOUNT',
    });

    const unlinked = await request('/unlink-account', {
      body: { accountId: line.id },
      cookie,
    });
    expect(unlinked.status).toBe(200);
    expect(await accountsOf('cy@example.com')).toMatchObject([
      { provider_id: 'credential' },
    ]);
  });

  it('設定了 LINE 才列為可以連結的服務', () => {
    const controller = new LinkProvidersController();

    expect(controller.find()).toEqual({ providers: ['google', 'line'] });

    vi.stubEnv('LINE_CLIENT_SECRET', '');
    expect(controller.find()).toEqual({ providers: ['google'] });
  });
});
