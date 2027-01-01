import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import { passTwoFactor } from '../../test/two-factor-session.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import { OrganizationsService } from '../organizations/organizations.service.js';

import { runInAuthTransaction } from './auth-transaction.js';
import { runWithAuthHookState } from './hooks.js';
import { createAuthI18n } from './i18n.js';
import { authDatabase, createAuth } from './index.js';

const BASE_URL = 'http://localhost:3001';

const migration = readFileSync(
  './drizzle/0371_organization_qr_secret_required.sql',
  'utf8',
);

describe('門市的 QR code 金鑰', () => {
  let client: PGlite;
  let db: Transaction;
  let auth: ReturnType<typeof betterAuth>;
  let service: OrderQrService;
  let cookie = '';

  const request = (path: string, body: unknown) =>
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

  const createStore = async (slug: string) => {
    const response = await request('/organization/create', {
      name: slug,
      slug,
      addressCountry: 'TW',
      addressLocality: '大園區',
      addressRegion: '桃園市',
      streetAddress: '中正東路 1 號',
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { id: string }).id;
  };

  const counterTokenOf = async (slug: string) =>
    (await service.getOrderModeToken(slug, 'counter')).token;

  const isAccepted = async (slug: string, modeToken: string) =>
    !!(await service.scan(slug, { mode: 'counter', modeToken }))?.issued;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as Transaction;
    service = new OrderQrService(pglite as unknown as DrizzleDB);

    const { options } = createAuth(
      { sendVerificationEmail: vi.fn() } as never,
      { issueSignupCoupons: vi.fn() } as never,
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
  }, 60_000);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await client.close();
  });

  it('建立門市時產生各自的金鑰，尚未更換過', async () => {
    const [first, second] = [
      await createStore('first'),
      await createStore('second'),
    ];

    const secret = await service.secretOf(first);
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
    expect(await service.secretOf(second)).not.toBe(secret);
    expect(await service.getSecretStatus('first')).toEqual({
      restorable: false,
      rotatedAt: null,
    });
    await expect(service.restoreSecret('first')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('更換 BETTER_AUTH_SECRET 不影響已印出的 QR code', async () => {
    await createStore('printed');
    vi.stubEnv('BETTER_AUTH_SECRET', 'before');
    const printed = await counterTokenOf('printed');

    vi.stubEnv('BETTER_AUTH_SECRET', 'after');

    expect(await isAccepted('printed', printed)).toBe(true);
  });

  it('更換後舊的 QR code 失效，換回後恢復', async () => {
    await createStore('rotated');
    const printed = await counterTokenOf('rotated');

    expect(await service.rotateSecret('rotated')).toEqual({
      restorable: true,
      rotatedAt: expect.any(Date),
    });
    expect(await isAccepted('rotated', printed)).toBe(false);

    await service.restoreSecret('rotated');
    expect(await isAccepted('rotated', printed)).toBe(true);
  });

  it('新門市預設沒有貓速通，打開後才能產生並使用貓速通 QR code，關掉後失效', async () => {
    const id = await createStore('lane');
    const organizations = new OrganizationsService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
    );
    const scan = (modeToken: string) =>
      service.scan('lane', { mode: 'driveThru', modeToken });

    await expect(
      service.getOrderModeToken('lane', 'driveThru'),
    ).rejects.toMatchObject({ response: { code: 'driveThruUnavailable' } });

    await expect(
      organizations.setDriveThru(id, { driveThruEnabled: true }),
    ).resolves.toMatchObject({ driveThruEnabled: true });
    const { token } = await service.getOrderModeToken('lane', 'driveThru');
    const session = (await scan(token))?.issued;
    expect(session).toBeTruthy();
    const value = (session as { value: string }).value;
    await expect(service.findSession('lane', value)).resolves.toMatchObject({
      mode: 'driveThru',
    });

    await organizations.setDriveThru(id, { driveThruEnabled: false });
    expect(await scan(token)).toMatchObject({ issued: null });
    await expect(service.findSession('lane', value)).rejects.toMatchObject({
      response: { code: 'orderQrSessionNotFound' },
    });
  });

  it('migration 替沒有金鑰的既有門市各補一把，換過的維持原樣', async () => {
    const [missing, reset, kept] = [
      await createStore('missing'),
      await createStore('reset'),
      await createStore('kept'),
    ];
    const keptSecret = await service.secretOf(kept);
    await client.exec(`
      alter table organization_qr_secret alter column secret drop not null;
      delete from organization_qr_secret where organization_id = '${missing}';
      update organization_qr_secret set secret = null where organization_id = '${reset}';
    `);

    await client.exec(migration);

    const [missingSecret, resetSecret] = [
      await service.secretOf(missing),
      await service.secretOf(reset),
    ];
    expect(missingSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(resetSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(resetSecret).not.toBe(missingSecret);
    expect(await service.secretOf(kept)).toBe(keptSecret);
    expect(await service.getSecretStatus('missing')).toEqual({
      restorable: false,
      rotatedAt: null,
    });
  });
});
