import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { readFileSync } from 'node:fs';

import { createPGlite } from '../../test/pglite.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';
import type { ModerationStatus } from '../db/schema/users.js';

import { runInAuthTransaction } from './auth-transaction.js';
import {
  authHookState,
  passedNameStatus,
  runWithAuthHookState,
} from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';

const BASE_URL = 'http://localhost:3001';

describe('passedNameStatus', () => {
  it('只在名稱與審核通過的名稱相同時回傳 passed', () => {
    runWithAuthHookState(() => {
      authHookState().passedName = 'Ann';

      expect(passedNameStatus('Ann')).toBe('passed');
      expect(passedNameStatus('Ann ')).toBeUndefined();
      expect(passedNameStatus('Bo')).toBeUndefined();
    });
  });

  it('沒有 hook 狀態時不套用', () => {
    expect(passedNameStatus('Ann')).toBeUndefined();
  });
});

describe('註冊與修改個人資料時審核名稱', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let profile: Record<string, unknown>;
  const moderate = vi.fn<(name: string) => Promise<ModerationStatus>>();

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const zhTW = JSON.parse(
      readFileSync('src/i18n/zh-TW/auth.json', 'utf8'),
    ) as Record<string, string>;
    const { options } = createAuth(
      { sendVerificationEmail: vi.fn() } as never,
      { issueSignupCoupons: vi.fn() } as never,
      createAuthI18n({ t: () => zhTW } as never),
      {} as never,
      { moderate },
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

  beforeEach(() => {
    moderate.mockReset();
  });

  const request = (path: string, init: { body?: unknown; cookie?: string }) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: init.body ? 'POST' : 'GET',
            headers: {
              'accept-language': 'zh-TW',
              'content-type': 'application/json',
              origin: BASE_URL,
              ...(init.cookie && { cookie: init.cookie }),
            },
            body: init.body ? JSON.stringify(init.body) : undefined,
          }),
        ),
      ),
    );

  const cookieOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');

  const signUp = (email: string, name: string) =>
    request('/sign-up/email', {
      body: { email, firstName: 'Ann', name, password: 'password-1234' },
    });

  const userOf = async (email: string) => {
    const { rows } = await client.query<{
      name: string;
      name_moderation_status: ModerationStatus;
    }>('select name, name_moderation_status from "user" where email = $1', [
      email,
    ]);

    return rows[0];
  };

  const signIn = async (email: string, name: string) => {
    moderate.mockResolvedValueOnce('pending');
    expect((await signUp(email, name)).status).toBe(200);
    await client.query(
      'update "user" set email_verified = true where email = $1',
      [email],
    );

    return cookieOf(
      await request('/sign-in/email', {
        body: { email, password: 'password-1234' },
      }),
    );
  };

  it('註冊時名稱未通過審核就拒絕，不建立帳號', async () => {
    moderate.mockResolvedValue('rejected');

    const response = await signUp('rejected@example.com', 'Bad');

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'NAME_REJECTED',
      message: '無法使用這個名稱，請換一個名稱',
    });
    expect(moderate).toHaveBeenCalledWith('Bad');
    expect(await userOf('rejected@example.com')).toBeUndefined();
  });

  it('註冊時名稱通過審核就直接記為 passed', async () => {
    moderate.mockResolvedValue('passed');

    expect((await signUp('passed@example.com', 'Ann')).status).toBe(200);

    expect(await userOf('passed@example.com')).toEqual({
      name: 'Ann',
      name_moderation_status: 'passed',
    });
  });

  it('註冊時審核失敗維持 pending', async () => {
    moderate.mockResolvedValue('pending');

    expect((await signUp('pending@example.com', 'Ann')).status).toBe(200);

    expect(await userOf('pending@example.com')).toEqual({
      name: 'Ann',
      name_moderation_status: 'pending',
    });
  });

  it('修改名稱時通過審核就記為 passed，未通過就拒絕並保留原名', async () => {
    const cookie = await signIn('update@example.com', 'Ann');

    moderate.mockResolvedValueOnce('passed');
    expect(
      (await request('/update-user', { body: { name: 'Bo' }, cookie })).status,
    ).toBe(200);
    expect(await userOf('update@example.com')).toEqual({
      name: 'Bo',
      name_moderation_status: 'passed',
    });

    moderate.mockResolvedValueOnce('rejected');
    const rejected = await request('/update-user', {
      body: { name: 'Bad' },
      cookie,
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: 'NAME_REJECTED' });
    expect(await userOf('update@example.com')).toEqual({
      name: 'Bo',
      name_moderation_status: 'passed',
    });
  });

  it('修改名稱時審核失敗，換了名稱就回到 pending，沒換就保留原狀態', async () => {
    const cookie = await signIn('keep@example.com', 'Ann');
    await client.query(
      `update "user" set name_moderation_status = 'passed' where email = $1`,
      ['keep@example.com'],
    );

    moderate.mockResolvedValue('pending');
    await request('/update-user', { body: { name: 'Ann' }, cookie });
    expect(await userOf('keep@example.com')).toEqual({
      name: 'Ann',
      name_moderation_status: 'passed',
    });

    await request('/update-user', { body: { name: 'Bo' }, cookie });
    expect(await userOf('keep@example.com')).toEqual({
      name: 'Bo',
      name_moderation_status: 'pending',
    });
  });

  it('未登入的修改個人資料請求不送審', async () => {
    moderate.mockResolvedValue('rejected');

    const response = await request('/update-user', { body: { name: 'Bad' } });

    expect(response.status).toBe(401);
    expect(moderate).not.toHaveBeenCalled();
  });

  it('名稱沒變時不送審，已被判 rejected 的會員仍可儲存其他欄位', async () => {
    const cookie = await signIn('unchanged@example.com', 'Ann');
    await client.query(
      `update "user" set name_moderation_status = 'rejected' where email = $1`,
      ['unchanged@example.com'],
    );
    moderate.mockReset();
    moderate.mockResolvedValue('rejected');

    const response = await request('/update-user', {
      body: { name: 'Ann', lastName: 'Lee' },
      cookie,
    });

    expect(response.status).toBe(200);
    expect(moderate).not.toHaveBeenCalled();
    expect(await userOf('unchanged@example.com')).toEqual({
      name: 'Ann',
      name_moderation_status: 'rejected',
    });
  });

  it('沒有帶名稱或名稱只有空白時不送審', async () => {
    const cookie = await signIn('blank@example.com', 'Ann');
    moderate.mockReset();

    await request('/update-user', { body: { lastName: 'Lee' }, cookie });
    await request('/update-user', { body: { name: '  ' }, cookie });

    expect(moderate).not.toHaveBeenCalled();
  });

  it('Google 註冊不審核也不擋', async () => {
    moderate.mockResolvedValue('rejected');
    profile = {
      sub: 'google@example.com',
      email: 'google@example.com',
      email_verified: true,
      name: 'Bad',
    };

    const signInResponse = await request('/sign-in/social', {
      body: { provider: 'google', callbackURL: `${BASE_URL}/` },
    });
    const { url } = (await signInResponse.json()) as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    const callback = await request(
      `/callback/google?code=code&state=${state}`,
      { cookie: cookieOf(signInResponse) },
    );

    expect(callback.status).toBe(302);
    expect(moderate).not.toHaveBeenCalled();
    expect(await userOf('google@example.com')).toEqual({
      name: 'Bad',
      name_moderation_status: 'pending',
    });
  });
});
