import { readFileSync } from 'node:fs';

import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { passTwoFactor } from '../../test/two-factor-session.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';

const BASE_URL = 'http://localhost:3001';

const ADDRESS = {
  addressCountry: 'TW',
  addressLocality: '大園區',
  addressRegion: '桃園市',
  streetAddress: '中正東路 1 號',
};

const authTranslations = (lang: string) =>
  JSON.parse(readFileSync(`src/i18n/${lang}/auth.json`, 'utf8')) as Record<
    string,
    string
  >;

describe('門市幣別只接受金流支援的幣別', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let cookie = '';
  let organizationId: string;
  let slugIndex = 0;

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

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;

    const { options } = createAuth(
      { sendVerificationEmail: vi.fn() } as never,
      { issueSignupCoupons: vi.fn() } as never,
      createAuthI18n({
        t: (_key: string, { lang }: { lang: string }) => authTranslations(lang),
      } as never),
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

    await request('/sign-up/email', {
      email: 'ann@example.com',
      firstName: 'Ann',
      name: 'Ann',
      password: 'password-1234',
    });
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

    const organization = await request('/organization/create', {
      name: 'Biru',
      slug: 'biru',
      currency: 'TWD',
      ...ADDRESS,
    });
    expect(organization.status).toBe(200);
    ({ id: organizationId } = (await organization.json()) as { id: string });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it.each([['JPY'], ['twd'], [''], [null]])(
    '建立與更新門市時擋下 %j，並以請求語系翻譯錯誤訊息',
    async (currency) => {
      const created = await request('/organization/create', {
        name: 'Currency',
        slug: `currency-${slugIndex++}`,
        ...ADDRESS,
        currency,
      });
      const updated = await request('/organization/update', {
        organizationId,
        data: { currency },
      });

      for (const response of [created, updated]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          code: 'UNSUPPORTED_CURRENCY',
          message: authTranslations('zh-TW').UNSUPPORTED_CURRENCY,
        });
      }
    },
  );

  it('更新門市時接受 TWD', async () => {
    const response = await request('/organization/update', {
      organizationId,
      data: { currency: 'TWD' },
    });

    expect(response.status).toBe(200);
  });

  it('建立門市時沒帶幣別就存成 TWD', async () => {
    const response = await request('/organization/create', {
      name: 'Default',
      slug: `currency-${slugIndex++}`,
      ...ADDRESS,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ currency: 'TWD' });
  });

  it('既有的非 TWD 門市只更新其他欄位時不會被擋', async () => {
    await client.query(
      `update organization set currency = 'JPY' where id = '${organizationId}'`,
    );
    onTestFinished(async () => {
      await client.query(
        `update organization set currency = 'TWD' where id = '${organizationId}'`,
      );
    });

    const response = await request('/organization/update', {
      organizationId,
      data: { name: 'Biru Tokyo' },
    });

    expect(response.status).toBe(200);
  });
});
