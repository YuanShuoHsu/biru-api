import { GUARDS_METADATA } from '@nestjs/common/constants';

import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth/minimal';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { totpOf } from '../../test/totp.js';
import type { Transaction } from '../attendance/attendance-audit.js';
import { runInAuthTransaction } from '../auth/auth-transaction.js';
import { runWithAuthHookState } from '../auth/hooks.js';
import { createAuthI18n } from '../auth/i18n.js';
import { authDatabase, createAuth } from '../auth/index.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { TwoFactorResetService } from './two-factor-reset.service.js';
import { UsersController } from './users.controller.js';

const BASE_URL = 'http://localhost:3001';
const PASSWORD = 'password-1234';

describe('TwoFactorResetService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let auth: ReturnType<typeof betterAuth>;
  let service: TwoFactorResetService;
  const onTwoFactorReset = vi.fn<MailsService['onTwoFactorReset']>();

  const request = (path: string, body?: unknown, cookie?: string) =>
    runWithAuthHookState(() =>
      runInAuthTransaction(db as unknown as Transaction, () =>
        auth.handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              'content-type': 'application/json',
              origin: BASE_URL,
              ...(cookie && { cookie }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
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

  const signIn = (id: string, cookie?: string) =>
    request(
      '/sign-in/email',
      { email: `${id}@example.com`, password: PASSWORD },
      cookie,
    );

  const enableTotp = async (cookie: string) => {
    const enabled = await request(
      '/two-factor/enable',
      { password: PASSWORD },
      cookie,
    );
    expect(enabled.status).toBe(200);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    const secret = new URL(totpURI).searchParams.get('secret')!;
    const verified = await request(
      '/two-factor/verify-totp',
      { code: totpOf(secret) },
      cookie,
    );
    expect(verified.status).toBe(200);

    return secret;
  };

  const signUp = async (name: string) => {
    const signedUp = await request('/sign-up/email', {
      email: `${name}@example.com`,
      firstName: name,
      name,
      password: PASSWORD,
    });
    expect(signedUp.status).toBe(200);
    await client.query(
      `update "user" set email_verified = true where name = $1`,
      [name],
    );
    const { rows } = await client.query<{ id: string }>(
      `select id from "user" where name = $1`,
      [name],
    );

    return rows[0].id;
  };

  const signUpWithTrustedDevice = async (name: string) => {
    const id = await signUp(name);
    const secret = await enableTotp(cookieOf(await signIn(name)));
    const trusted = await request(
      '/two-factor/verify-totp',
      { code: totpOf(secret), trustDevice: true },
      cookieOf(await signIn(name)),
    );
    expect(trusted.status).toBe(200);
    await client.query(
      `insert into passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up)
       values ($1 || '-1', 'key', $1, $1 || '-c1', 0, 'multiDevice', true),
              ($1 || '-2', 'key', $1, $1 || '-c2', 0, 'multiDevice', true)`,
      [id],
    );

    return { id, cookie: cookieOf(trusted) };
  };

  const stateOf = async (id: string) =>
    (
      await client.query(
        `select u.two_factor_enabled as enabled,
           (select count(*)::int from two_factor where user_id = u.id) as "twoFactors",
           (select count(*)::int from passkey where user_id = u.id) as passkeys,
           (select count(*)::int from session where user_id = u.id) as sessions,
           (select count(*)::int from verification where value = u.id and identifier like 'trust-device-%') as "trustedDevices"
         from "user" u where u.id = $1`,
        [id],
      )
    ).rows[0];

  const auditOf = async (id: string) =>
    (
      await client.query(
        `select actor_id, actor_name, actor_email, organization_id, resource, resource_label, action, changes
         from audit_log where resource_id = $1 and changes ? 'twoFactorReset'`,
        [id],
      )
    ).rows;

  let rootId: string;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new TwoFactorResetService(db, {
      onTwoFactorReset,
    } as unknown as MailsService);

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
      database: authDatabase(db as unknown as Transaction),
      secret: 'test-secret-test-secret-test-secret',
      rateLimit: { enabled: false },
    }) as unknown as ReturnType<typeof betterAuth>;

    rootId = await signUp('root');
    await client.query(`update "user" set role = 'admin' where id = $1`, [
      rootId,
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    onTwoFactorReset.mockReset();
  });

  it('只清掉本人的兩步驟驗證、通行金鑰、信任裝置與 session，記下操作者並以本人的語言寄信', async () => {
    const ann = await signUpWithTrustedDevice('ann');
    const bo = await signUpWithTrustedDevice('bo');
    await client.query(`update "user" set lang = 'ja' where id = $1`, [ann.id]);
    await client.query(
      `insert into session (id, token, user_id, impersonated_by, expires_at, updated_at)
       values ('impersonated', 'impersonated', $1, $2, now() + interval '1 hour', now())`,
      [bo.id, ann.id],
    );
    const before = await stateOf(bo.id);
    expect(await stateOf(ann.id)).toEqual({
      enabled: true,
      twoFactors: 1,
      passkeys: 2,
      sessions: 2,
      trustedDevices: 1,
    });
    onTwoFactorReset.mockImplementation(async () => {
      expect(await auditOf(ann.id)).toHaveLength(1);
    });

    await service.reset(ann.id, rootId);

    expect(await stateOf(ann.id)).toEqual({
      enabled: false,
      twoFactors: 0,
      passkeys: 0,
      sessions: 0,
      trustedDevices: 0,
    });
    expect(before).toEqual({
      enabled: true,
      twoFactors: 1,
      passkeys: 2,
      sessions: 3,
      trustedDevices: 1,
    });
    expect(await stateOf(bo.id)).toEqual({
      ...(before as object),
      sessions: 2,
    });
    expect(
      await (await request('/get-session', undefined, ann.cookie)).json(),
    ).toBeNull();
    expect(
      await (await request('/get-session', undefined, bo.cookie)).json(),
    ).toMatchObject({ user: { id: bo.id } });
    expect(await (await signIn('bo', bo.cookie)).json()).toMatchObject({
      user: { id: bo.id },
    });
    expect(await auditOf(ann.id)).toEqual([
      {
        actor_id: rootId,
        actor_name: 'root',
        actor_email: 'root@example.com',
        organization_id: null,
        resource: 'user',
        resource_label: 'ann',
        action: 'update',
        changes: {
          twoFactorReset: { before: false, after: true },
          revokedSessions: { before: null, after: 3 },
        },
      },
    ]);
    expect(
      (
        await client.query(
          `select distinct table_name from deleted_record where data ->> 'user_id' = $1`,
          [ann.id],
        )
      ).rows,
    ).toEqual([{ table_name: 'passkey' }]);
    expect(onTwoFactorReset).toHaveBeenCalledExactlyOnceWith({
      user: expect.objectContaining({
        email: 'ann@example.com',
        lang: 'ja',
        name: 'ann',
      }),
    });
  });

  it('重設後只用密碼就能登入，並能重新啟用驗證器 App', async () => {
    const { id, cookie } = await signUpWithTrustedDevice('cy');
    await service.reset(id, rootId);

    const signedIn = await signIn('cy', cookie);
    expect(await signedIn.json()).toMatchObject({ user: { id } });
    await enableTotp(cookieOf(signedIn));

    expect(await stateOf(id)).toMatchObject({ enabled: true, twoFactors: 1 });
    expect(await (await signIn('cy', cookie)).json()).toMatchObject({
      twoFactorRedirect: true,
    });
  });

  it('旗標已關閉但還留著驗證器資料的帳號也能重設', async () => {
    const { id } = await signUpWithTrustedDevice('di');
    await client.query(
      `update "user" set two_factor_enabled = false where id = $1`,
      [id],
    );
    await client.query(`delete from passkey where user_id = $1`, [id]);

    await service.reset(id, rootId);

    expect(await stateOf(id)).toMatchObject({ enabled: false, twoFactors: 0 });
  });

  it('不能重設自己的，資料不變也不寄信', async () => {
    const { id } = await signUpWithTrustedDevice('eve');
    const before = await stateOf(id);

    await expect(service.reset(id, id)).rejects.toMatchObject({
      status: 400,
      response: { code: 'cannotResetOwnTwoFactor' },
    });

    expect(await stateOf(id)).toEqual(before);
    expect(onTwoFactorReset).not.toHaveBeenCalled();
  });

  it('使用者不存在回 404', async () => {
    await expect(service.reset('missing', rootId)).rejects.toMatchObject({
      status: 404,
      response: { code: 'userNotFound' },
    });
    expect(onTwoFactorReset).not.toHaveBeenCalled();
  });

  it('沒有兩步驟驗證也沒有通行金鑰時回 400，不登出也不寄信', async () => {
    const id = await signUp('fay');
    await signIn('fay');

    await expect(service.reset(id, rootId)).rejects.toMatchObject({
      status: 400,
      response: { code: 'nothingToReset' },
    });

    expect(await stateOf(id)).toMatchObject({ sessions: 1 });
    expect(await auditOf(id)).toEqual([]);
    expect(onTwoFactorReset).not.toHaveBeenCalled();
  });

  it('異動紀錄寫入失敗時全部復原，不寄信', async () => {
    const { id } = await signUpWithTrustedDevice('gil');
    const before = await stateOf(id);

    await expect(service.reset(id, 'missing-actor')).rejects.toThrow();

    expect(await stateOf(id)).toEqual(before);
    expect(onTwoFactorReset).not.toHaveBeenCalled();
  });
});

describe('UsersController.resetTwoFactor', () => {
  it('只有平台管理員能呼叫', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, UsersController)).toEqual([
      AdminGuard,
    ]);
  });

  it.each([
    ['一般 session 是登入者', null, 'root'],
    ['模擬登入的 session 是發起的平台管理員', 'boss', 'boss'],
  ])('操作者：%s', async (_, impersonatedBy, actorId) => {
    const reset = vi.fn();
    const controller = new UsersController(
      {} as never,
      {} as never,
      { reset } as never,
    );

    await controller.resetTwoFactor('ann', {
      session: { impersonatedBy },
      user: { id: 'root' },
    } as never);

    expect(reset).toHaveBeenCalledExactlyOnceWith('ann', actorId);
  });
});
