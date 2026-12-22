import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Request, Response } from 'express';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { TABLET_REVOKED_EVENT } from '../events/tablet-revoked.event.js';

import {
  hashSecret,
  PAIRING_CODE_ALPHABET,
  pairingCode,
  TABLET_DEVICE_COOKIE,
} from './tablet-credentials.js';
import { TabletPairingsController } from './tablet-pairings.controller.js';
import { TabletsService } from './tablets.service.js';

describe('pairingCode', () => {
  it('8 碼，只用不易混淆的字元', () => {
    for (let i = 0; i < 200; i++)
      expect(pairingCode()).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/);
    expect(PAIRING_CODE_ALPHABET).not.toMatch(/[01OIL]/);
  });
});

describe('TabletsService（PGlite）', () => {
  let client: PGlite;
  let service: TabletsService;
  let controller: TabletPairingsController;
  const emit = vi.fn();

  const pair = (code: string, name = '櫃台平板') =>
    service.approve('org', 'owner', { code, name, purpose: 'order' });

  const pollAsTablet = async (
    pairingId: string,
    pollSecret: string,
    previousCredential?: string,
  ) => {
    const req = {
      cookies: previousCredential
        ? { [TABLET_DEVICE_COOKIE]: previousCredential }
        : {},
    };
    const res = { cookie: vi.fn() };
    const body = await controller.poll(
      pairingId,
      { pollSecret },
      req as unknown as Request,
      res as unknown as Response,
    );
    const credential = res.cookie.mock.calls[0]?.[1] as string | undefined;
    return { body, cookie: res.cookie, credential };
  };

  const pairTablet = async (name = '櫃台平板', previousCredential?: string) => {
    const pairing = await service.createPairing();
    const device = await pair(pairing.code, name);
    const { credential } = await pollAsTablet(
      pairing.id,
      pairing.pollSecret,
      previousCredential,
    );
    return { device, credential: credential! };
  };

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new TabletsService(
      db as unknown as DrizzleDB,
      {
        getOrThrow: () => 'http://admin.test',
      } as unknown as ConfigService,
      { emit } as unknown as EventEmitter2,
    );
    controller = new TabletPairingsController(service);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    emit.mockClear();
    await client.exec(`
      truncate tablet_pairing, tablet_device, organization, "user", deleted_record cascade;
      insert into "user" (id, name, first_name, email, lang) values ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW');
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
    `);
  });

  it('建立 pairing 只存代碼與輪詢密鑰的雜湊，10 分鐘到期，QR 指向後台綁定網址', async () => {
    const before = Date.now();
    const pairing = await service.createPairing();

    expect(pairing.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/);
    expect(pairing.pollSecret).toMatch(/^[\w-]{43}$/);
    expect(pairing.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
      10 * 60 * 1000,
    );
    expect(pairing.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      10 * 60 * 1000,
    );
    expect(pairing.qrSvg).toMatch(/^<svg/);
    expect(pairing.interval).toBe(5);
    const { rows } = await client.query(
      `select code_hash, poll_secret_hash, tablet_device_id from tablet_pairing where id = $1`,
      [pairing.id],
    );
    expect(rows).toEqual([
      {
        code_hash: hashSecret(pairing.code),
        poll_secret_hash: hashSecret(pairing.pollSecret),
        tablet_device_id: null,
      },
    ]);
  });

  it('核准前輪詢回 pending，不設 cookie', async () => {
    const pairing = await service.createPairing();

    const { body, cookie } = await pollAsTablet(pairing.id, pairing.pollSecret);

    expect(body).toEqual({ status: 'pending' });
    expect(cookie).not.toHaveBeenCalled();
  });

  it('核准後輪詢以 cookie 發出憑證、寫入雜湊並刪掉 pairing', async () => {
    const pairing = await service.createPairing();
    const device = await pair(pairing.code, '點餐平板');

    expect(device).toMatchObject({
      name: '點餐平板',
      purpose: 'order',
      revokedAt: null,
      claimed: false,
    });
    expect(device).not.toHaveProperty('credentialHash');

    const { body, cookie } = await pollAsTablet(pairing.id, pairing.pollSecret);

    expect(body).toEqual({
      status: 'approved',
      organizationSlug: 'biru',
      purpose: 'order',
      name: '點餐平板',
    });
    expect(cookie).toHaveBeenCalledOnce();
    const [name, credential, options] = cookie.mock.calls[0] as [
      string,
      string,
      { httpOnly: boolean; expires: Date },
    ];
    expect(name).toBe(TABLET_DEVICE_COOKIE);
    expect(credential).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(body)).not.toContain(credential);
    expect(options.httpOnly).toBe(true);
    expect(options.expires.getTime() - Date.now()).toBeGreaterThan(
      399 * 24 * 60 * 60 * 1000,
    );
    const devices = await client.query(
      `select credential_hash, created_by, last_seen_at is not null as seen from tablet_device`,
    );
    expect(devices.rows).toEqual([
      {
        credential_hash: hashSecret(credential),
        created_by: 'owner',
        seen: true,
      },
    ]);
    const pairings = await client.query(`select id from tablet_pairing`);
    expect(pairings.rows).toEqual([]);

    await expect(
      pollAsTablet(pairing.id, pairing.pollSecret),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'tabletPairingNotFound' },
    });
  });

  it('代碼不分大小寫，但只能核准一次', async () => {
    const pairing = await service.createPairing();

    await pair(pairing.code.toLowerCase().replace(/^(....)/, '$1-'));

    await expect(pair(pairing.code)).rejects.toMatchObject({
      status: 404,
      response: { code: 'tabletPairingCodeInvalid' },
    });
  });

  it('代碼錯誤或過期時不能核准', async () => {
    const pairing = await service.createPairing();
    const wrong = PAIRING_CODE_ALPHABET.split('').find(
      (character) => character !== pairing.code[0],
    )!;

    await expect(
      pair(`${wrong}${pairing.code.slice(1)}`),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'tabletPairingCodeInvalid' },
    });

    await client.query(
      `update tablet_pairing set expires_at = now() - interval '1 second' where id = $1`,
      [pairing.id],
    );
    await expect(pair(pairing.code)).rejects.toMatchObject({
      status: 404,
      response: { code: 'tabletPairingCodeInvalid' },
    });
    const devices = await client.query(`select id from tablet_device`);
    expect(devices.rows).toEqual([]);
  });

  it('輪詢密鑰錯誤、pairing 不存在或過期都回 404', async () => {
    const pairing = await service.createPairing();
    await pair(pairing.code);

    for (const [id, secret] of [
      [pairing.id, `${pairing.pollSecret}x`],
      ['missing', pairing.pollSecret],
    ])
      await expect(pollAsTablet(id, secret)).rejects.toMatchObject({
        status: 404,
        response: { code: 'tabletPairingNotFound' },
      });

    await client.query(
      `update tablet_pairing set expires_at = now() - interval '1 second' where id = $1`,
      [pairing.id],
    );
    await expect(
      pollAsTablet(pairing.id, pairing.pollSecret),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'tabletPairingNotFound' },
    });
    const devices = await client.query(
      `select credential_hash from tablet_device`,
    );
    expect(devices.rows).toEqual([{ credential_hash: null }]);
  });

  it('快到期才核准時，留至少 1 分鐘讓平板輪詢領取憑證', async () => {
    const pairing = await service.createPairing();
    await client.query(
      `update tablet_pairing set expires_at = now() + interval '2 seconds' where id = $1`,
      [pairing.id],
    );

    await pair(pairing.code);

    const { rows } = await client.query<{ remaining: number }>(
      `select extract(epoch from expires_at - now()) as remaining from tablet_pairing where id = $1`,
      [pairing.id],
    );
    expect(Number(rows[0].remaining)).toBeGreaterThan(55);
    const { body } = await pollAsTablet(pairing.id, pairing.pollSecret);
    expect(body).toMatchObject({ status: 'approved' });
  });

  it('撤銷過的平板不能領取憑證', async () => {
    const pairing = await service.createPairing();
    const device = await pair(pairing.code);
    await client.query(
      `update tablet_device set revoked_at = now() where id = $1`,
      [device.id],
    );

    await expect(
      pollAsTablet(pairing.id, pairing.pollSecret),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'tabletPairingNotFound' },
    });
    const devices = await client.query(
      `select credential_hash from tablet_device`,
    );
    expect(devices.rows).toEqual([{ credential_hash: null }]);
  });

  it('刪除平板會留存到 deleted_record，pairing 不留存', async () => {
    const pairing = await service.createPairing();
    const device = await pair(pairing.code);

    await client.query(`delete from tablet_device where id = $1`, [device.id]);

    const captured = await client.query(
      `select table_name, record_id from deleted_record order by table_name`,
    );
    expect(captured.rows).toEqual([
      { table_name: 'tablet_device', record_id: device.id },
    ]);
  });

  it('列表只列本門市未撤銷的平板，並標出是否已領取憑證', async () => {
    const claimed = await pairTablet('點餐平板');
    const unclaimed = await pair(
      (await service.createPairing()).code,
      '候位平板',
    );
    const revoked = await pairTablet('舊平板');
    await service.revoke('org', revoked.device.id);
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into tablet_device (id, organization_id, purpose, name) values ('elsewhere', 'other', 'order', '別店平板');
    `);

    const tablets = await service.findAll('org');

    expect(tablets.map(({ id, claimed }) => ({ id, claimed }))).toEqual([
      { id: claimed.device.id, claimed: true },
      { id: unclaimed.id, claimed: false },
    ]);
  });

  it('撤銷立即讓憑證失效、刪掉未領取的 pairing，紀錄保留', async () => {
    const { device, credential } = await pairTablet();
    const pending = await service.createPairing();
    const unclaimed = await pair(pending.code);

    await service.revoke('org', device.id);
    await service.revoke('org', unclaimed.id);

    expect(await service.findByCredential(credential)).toBeNull();
    await expect(
      pollAsTablet(pending.id, pending.pollSecret),
    ).rejects.toMatchObject({ status: 404 });
    const { rows } = await client.query(
      `select id, credential_hash, revoked_at is not null as revoked from tablet_device order by created_at`,
    );
    expect(rows).toEqual([
      { id: device.id, credential_hash: null, revoked: true },
      { id: unclaimed.id, credential_hash: null, revoked: true },
    ]);
    expect(emit.mock.calls).toEqual([
      [TABLET_REVOKED_EVENT, { tabletId: device.id }],
      [TABLET_REVOKED_EVENT, { tabletId: unclaimed.id }],
    ]);
    expect(await service.isActive(device.id)).toBe(false);
    const captured = await client.query(`select id from deleted_record`);
    expect(captured.rows).toEqual([]);
  });

  it('撤銷不存在、已撤銷或別店的平板回 404', async () => {
    const { device } = await pairTablet();
    await service.revoke('org', device.id);
    emit.mockClear();

    for (const [organizationId, id] of [
      ['org', device.id],
      ['org', 'missing'],
    ])
      await expect(service.revoke(organizationId, id)).rejects.toMatchObject({
        status: 404,
        response: { code: 'tabletNotFound' },
      });

    const other = await pairTablet();
    await expect(
      service.revoke('other', other.device.id),
    ).rejects.toMatchObject({ status: 404 });
    expect(emit).not.toHaveBeenCalled();
    expect(await service.isActive(other.device.id)).toBe(true);
  });

  it('帶舊憑證重新綁定時撤銷舊平板', async () => {
    const first = await pairTablet('第一次');
    expect(emit).not.toHaveBeenCalled();

    const second = await pairTablet('第二次', first.credential);

    expect(emit).toHaveBeenCalledExactlyOnceWith(TABLET_REVOKED_EVENT, {
      tabletId: first.device.id,
    });

    expect(await service.findByCredential(first.credential)).toBeNull();
    expect(await service.findByCredential(second.credential)).toMatchObject({
      id: second.device.id,
    });
    expect((await service.findAll('org')).map(({ id }) => id)).toEqual([
      second.device.id,
    ]);
  });

  it('以憑證找到平板與門市', async () => {
    const { device, credential } = await pairTablet('點餐平板');
    await client.query(
      `update organization set dine_in_table_count = 12 where id = 'org'`,
    );

    expect(await service.findByCredential(credential)).toEqual({
      id: device.id,
      name: '點餐平板',
      purpose: 'order',
      organizationId: 'org',
      organizationSlug: 'biru',
      organizationName: 'Biru',
      dineInTableCount: 12,
    });
    for (const invalid of [`${credential}x`, '', undefined, [credential]])
      expect(await service.findByCredential(invalid)).toBeNull();
  });
});
