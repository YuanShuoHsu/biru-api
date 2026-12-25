import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { readFileSync } from 'node:fs';

import { createPGlite } from '../../test/pglite.js';
import { passTwoFactor } from '../../test/two-factor-session.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';
import { normalizeUserFields } from './user-fields.js';

const BASE_URL = 'http://localhost:3001';

describe('normalizeUserFields', () => {
  it('不碰沒有傳的欄位', () => {
    expect(normalizeUserFields({ name: 'Ann' }, 'update')).toEqual({
      name: 'Ann',
    });
  });

  it('值是 undefined 的欄位視為沒有傳，不會被清空', () => {
    expect(
      normalizeUserFields(
        { firstName: undefined, lastName: undefined, phoneNumber: undefined },
        'update',
      ),
    ).toEqual({
      firstName: undefined,
      lastName: undefined,
      phoneNumber: undefined,
    });
  });

  it('建立時沒有名就擋下', () => {
    expect(() => normalizeUserFields({ name: 'Ann' }, 'create')).toThrow(
      'firstName is required',
    );
  });

  it('去掉名的前後空白', () => {
    expect(normalizeUserFields({ firstName: ' Ann ' }, 'update')).toEqual({
      firstName: 'Ann',
    });
  });

  it.each([[''], ['  '], [null], [123]])('名是 %j 時擋下', (firstName) => {
    expect(() => normalizeUserFields({ firstName }, 'update')).toThrow(
      'firstName is required',
    );
  });

  it.each([[''], ['  '], [null]])('姓與電話是 %j 時清空成 null', (value) => {
    expect(
      normalizeUserFields({ lastName: value, phoneNumber: value }, 'update'),
    ).toEqual({ lastName: null, phoneNumber: null });
  });

  it('姓與電話不是字串時擋下', () => {
    expect(() => normalizeUserFields({ lastName: 123 }, 'update')).toThrow(
      'lastName must be a string',
    );
    expect(() =>
      normalizeUserFields({ phoneNumber: 886912345678 }, 'update'),
    ).toThrow('phoneNumber must be a string');
  });

  it('型別錯誤帶 code，讓 i18n 能翻譯', () => {
    expect(() =>
      normalizeUserFields({ phoneNumber: 886912345678 }, 'update'),
    ).toThrow(
      expect.objectContaining({
        body: expect.objectContaining({ code: 'VALIDATION_ERROR' }),
      }),
    );
  });
});

describe('user_name_phone_not_blank', () => {
  let client: PGlite;

  beforeAll(async () => {
    client = createPGlite();
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const insertUser = (id: string, columns: Record<string, string | null>) =>
    client.query(
      `insert into "user" (id, name, email, updated_at, first_name, last_name, phone_number)
       values ($1, 'Ann', $1 || '@example.com', now(), $2, $3, $4)`,
      [id, columns.firstName, columns.lastName, columns.phoneNumber],
    );

  it('允許沒有姓與電話', async () => {
    await expect(
      insertUser('a', { firstName: 'Ann', lastName: null, phoneNumber: null }),
    ).resolves.toBeDefined();
  });

  it.each([
    { firstName: ' ', lastName: null, phoneNumber: null },
    { firstName: 'Ann', lastName: '', phoneNumber: null },
    { firstName: 'Ann', lastName: null, phoneNumber: ' ' },
  ])('資料庫擋下空白值 %j', async (columns) => {
    await expect(insertUser('b', columns)).rejects.toThrow(
      'user_name_phone_not_blank',
    );
  });
});

describe('經由 Better Auth 更新使用者', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let cookie: string;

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
      { moderate: async () => 'pending' },
    );
    auth = betterAuth({
      ...options,
      baseURL: BASE_URL,
      database: authDatabase(db),
      rateLimit: { enabled: false },
      secret: 'test-secret-test-secret-test-secret',
    }) as unknown as ReturnType<typeof betterAuth>;

    const signUp = await request('/sign-up/email', {
      email: 'ann@example.com',
      firstName: ' Ann ',
      lastName: ' ',
      name: 'Ann',
      password: 'password-1234',
    });
    expect(signUp.status).toBe(200);
    const bo = await request('/sign-up/email', {
      email: 'bo@example.com',
      firstName: 'Bo',
      name: 'Bo',
      password: 'password-1234',
    });
    expect(bo.status).toBe(200);
    await client.query(
      `update "user" set email_verified = true, role = 'admin' where email = 'ann@example.com'`,
    );

    const signIn = await request('/sign-in/email', {
      email: 'ann@example.com',
      password: 'password-1234',
    });
    cookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    await passTwoFactor(client);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const request = (path: string, body: unknown) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: 'POST',
            headers: {
              'accept-language': 'zh-TW',
              'content-type': 'application/json',
              origin: BASE_URL,
              ...(cookie && { cookie }),
            },
            body: JSON.stringify(body),
          }),
        ),
      ),
    );

  const columns = async () => {
    const { rows } = await client.query<{
      first_name: string;
      last_name: string | null;
      phone_number: string | null;
    }>(
      `select first_name, last_name, phone_number from "user" where email = 'ann@example.com'`,
    );

    return rows[0];
  };

  it('註冊時去掉名的空白，空白的姓存成 null', async () => {
    expect(await columns()).toEqual({
      first_name: 'Ann',
      last_name: null,
      phone_number: null,
    });
  });

  it('註冊時名是空白就擋下並回傳使用者語系的訊息', async () => {
    const response = await request('/sign-up/email', {
      email: 'cy@example.com',
      firstName: '  ',
      name: 'Cy',
      password: 'password-1234',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'FIRST_NAME_REQUIRED',
      message: '請輸入名字',
    });
  });

  it('可以填入再清空姓與電話', async () => {
    const fill = await request('/update-user', {
      lastName: 'Lee',
      phoneNumber: '+886912345678',
    });
    expect(fill.status).toBe(200);
    expect(await columns()).toMatchObject({
      last_name: 'Lee',
      phone_number: '+886912345678',
    });

    const clear = await request('/update-user', {
      lastName: '',
      phoneNumber: '',
    });
    expect(clear.status).toBe(200);
    expect(await columns()).toMatchObject({
      last_name: null,
      phone_number: null,
    });
  });

  it('不能清空名', async () => {
    const response = await request('/update-user', { firstName: '' });

    expect(response.status).toBe(400);
    expect(await columns()).toMatchObject({ first_name: 'Ann' });
  });

  it.each([
    [{ name: 'x'.repeat(101) }, '姓名不能超過 100 個字'],
    [{ firstName: 'x'.repeat(101) }, '姓名不能超過 100 個字'],
    [{ lastName: 'x'.repeat(101) }, '姓名不能超過 100 個字'],
    [{ bio: 'x'.repeat(161) }, '自我介紹不能超過 160 個字'],
  ])('擋下過長的姓名與自我介紹', async (body, message) => {
    const response = await request('/update-user', body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message });
  });

  it('可以存長度剛好的姓名與自我介紹', () => {
    const user = {
      name: 'x'.repeat(100),
      firstName: 'x'.repeat(100),
      lastName: 'x'.repeat(100),
      bio: 'x'.repeat(160),
    };

    expect(normalizeUserFields(user, 'update')).toEqual(user);
  });

  it('排行榜的身分與審核欄位不能經由 update-user 寫入', async () => {
    for (const body of [
      { leaderboardDisplay: 'name' },
      { leaderboardNickname: 'Ann' },
      { nameModerationStatus: 'passed' },
    ]) {
      const response = await request('/update-user', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('名稱真的改變才要重新審核', async () => {
    const status = async () =>
      (
        await client.query<{ name_moderation_status: string }>(
          `select name_moderation_status from "user" where email = 'ann@example.com'`,
        )
      ).rows[0].name_moderation_status;
    await client.query(
      `update "user" set name_moderation_status = 'passed' where email = 'ann@example.com'`,
    );

    expect((await request('/update-user', { lastName: 'Lee' })).status).toBe(
      200,
    );
    expect(await status()).toBe('passed');

    expect((await request('/update-user', { name: 'Ann' })).status).toBe(200);
    expect(await status()).toBe('passed');

    expect((await request('/update-user', { name: 'Ann Lee' })).status).toBe(
      200,
    );
    expect(await status()).toBe('pending');
  });

  describe('電話重複', () => {
    const setPhone = (email: string, phoneNumber: string | null) =>
      client.query(`update "user" set phone_number = $2 where email = $1`, [
        email,
        phoneNumber,
      ]);
    const userId = async (email: string) =>
      (
        await client.query<{ id: string }>(
          `select id from "user" where email = $1`,
          [email],
        )
      ).rows[0].id;

    beforeEach(async () => {
      await setPhone('ann@example.com', '+886911111111');
      await setPhone('bo@example.com', '+886922222222');
    });

    const phoneNumberOf = async (email: string) =>
      (
        await client.query<{ phone_number: string | null }>(
          `select phone_number from "user" where email = $1`,
          [email],
        )
      ).rows[0].phone_number;

    it('兩位會員可以存同一支未驗證號碼', async () => {
      const response = await request('/update-user', {
        phoneNumber: '+886922222222',
      });

      expect(response.status).toBe(200);
      expect(await phoneNumberOf('ann@example.com')).toBe('+886922222222');
      expect(await phoneNumberOf('bo@example.com')).toBe('+886922222222');
    });

    it('平台管理員可以把使用者的電話改成別人的未驗證號碼', async () => {
      const response = await request('/admin/update-user', {
        userId: await userId('bo@example.com'),
        data: { phoneNumber: '+886911111111' },
      });

      expect(response.status).toBe(200);
      expect(await phoneNumberOf('bo@example.com')).toBe('+886911111111');
    });

    it('同一支已驗證號碼不能出現兩次', async () => {
      await client.query(
        `update "user" set phone_number_verified = true where email = $1`,
        ['ann@example.com'],
      );
      await setPhone('bo@example.com', '+886911111111');

      await expect(
        client.query(
          `update "user" set phone_number_verified = true where email = $1`,
          ['bo@example.com'],
        ),
      ).rejects.toThrow('user_verified_phone_number_unique');
    });
  });
});
