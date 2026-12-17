import { readFileSync } from 'node:fs';

import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { passTwoFactor } from '../../test/two-factor-session.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import { PICKUP_RULES } from '../common/constants/pickup.js';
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

describe('門市送出的自取規則欄位一律忽略', () => {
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
      ...ADDRESS,
    });
    expect(organization.status).toBe(200);
    ({ id: organizationId } = (await organization.json()) as { id: string });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const SENT = {
    pickupCutoffMinutes: 90,
    pickupLeadMinutes: 60,
    pickupMaxAdvanceDays: 30,
  };

  const storedRules = async (id: string) =>
    (
      await client.query<Record<string, number>>(
        `select pickup_cutoff_minutes as "pickupCutoffMinutes", pickup_lead_minutes as "pickupLeadMinutes", pickup_max_advance_days as "pickupMaxAdvanceDays" from organization where id = $1`,
        [id],
      )
    ).rows[0];

  it('建立門市時不寫入送出的值', async () => {
    const response = await request('/organization/create', {
      name: 'Pickup',
      slug: `pickup-${slugIndex++}`,
      ...ADDRESS,
      ...SENT,
    });

    expect(response.status).toBe(200);
    const { id } = (await response.json()) as { id: string };
    expect(await storedRules(id)).toEqual(PICKUP_RULES);
  });

  it.each([
    ['只送自取欄位', {}],
    ['連同其他欄位一起送', { telephone: '02-1234-5678' }],
  ])('更新門市時%s，不回 400 也不寫入', async (_, other) => {
    const response = await request('/organization/update', {
      organizationId,
      data: { ...SENT, ...other },
    });

    expect(response.status).toBe(200);
    expect(await storedRules(organizationId)).toEqual(PICKUP_RULES);
  });

  it.each([[-1], [1.5], [100000]])('不再驗證自取欄位的值 %j', async (value) => {
    const response = await request('/organization/update', {
      organizationId,
      data: { pickupLeadMinutes: value },
    });

    expect(response.status).toBe(200);
    expect(await storedRules(organizationId)).toEqual(PICKUP_RULES);
  });
});
