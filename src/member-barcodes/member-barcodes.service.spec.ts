import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { MEMBER_BARCODE_USED_EVENT } from '../events/member-barcode-used.event.js';
import { memberGrantCartHash } from '../tablets/member-grant-cart.js';

import type { RedeemMemberBarcodeDto } from './dto/member-barcode.dto.js';
import { MemberBarcodesService } from './member-barcodes.service.js';

const NOW = new Date('2026-12-24T04:00:00Z');

describe('MemberBarcodesService（PGlite）', () => {
  let client: PGlite;
  let service: MemberBarcodesService;
  const emit = vi.fn();
  const tablet = { id: 'tablet', organizationName: 'Biru' };
  const cart = {
    items: [{ menuItemId: 'latte', quantity: 1 }],
    mode: 'dineIn',
  } as unknown as Omit<RedeemMemberBarcodeDto, 'token'>;

  const redeem = (token: string) => service.redeem(tablet, { ...cart, token });

  const count = async (table: string) =>
    (await client.query(`select 1 from ${table}`)).rows.length;

  const rejectsWith = (code: string) => ({
    status: 400,
    response: { code },
  });

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new MemberBarcodesService(
      db as unknown as DrizzleDB,
      { emit } as unknown as EventEmitter2,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    emit.mockClear();
    await client.exec(`
      truncate organization, "user", deleted_record cascade;
      insert into "user" (id, name, first_name, email) values
        ('amy', '王小美', '小美', 'amy@example.com'),
        ('bo', 'Bo', 'Bo', 'bo@example.com');
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into tablet_device (id, organization_id, name, purpose) values
        ('tablet', 'org', '點餐平板', 'order');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('每次取得新的條碼，附上到期時間與伺服器時間', async () => {
    const first = await service.issue('amy');
    const second = await service.issue('amy');

    expect(first).toMatchObject({
      serverTime: NOW,
      expiresAt: new Date('2026-12-24T04:01:00Z'),
    });
    expect(first.qrSvg).toMatch(/^<svg/);
    expect(second.token).not.toBe(first.token);
    expect(await count('member_barcode')).toBe(1);
  });

  it('核銷後取得綁定購物車、10 分鐘到期的授權，名稱已遮蔽並通知會員', async () => {
    const { nonce, token } = await service.issue('amy');

    const grant = await redeem(token);

    expect(grant).toEqual({
      id: expect.any(String) as string,
      memberName: '王*美',
      expiresAt: new Date('2026-12-24T04:10:00Z'),
    });
    const { rows } = await client.query(
      'select id, tablet_device_id, user_id, cart_hash, used_at from tablet_member_grant',
    );
    expect(rows).toEqual([
      {
        id: grant.id,
        tablet_device_id: 'tablet',
        user_id: 'amy',
        cart_hash: memberGrantCartHash(cart),
        used_at: null,
      },
    ]);
    expect(emit).toHaveBeenCalledExactlyOnceWith(MEMBER_BARCODE_USED_EVENT, {
      nonce,
      organizationName: 'Biru',
      userId: 'amy',
    });
  });

  it('同一組條碼只能用一次，同時核銷也只有一次成功', async () => {
    const { token } = await service.issue('amy');

    const results = await Promise.allSettled([redeem(token), redeem(token)]);

    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    await expect(redeem(token)).rejects.toMatchObject(
      rejectsWith('memberBarcodeUsed'),
    );
    expect(await count('tablet_member_grant')).toBe(1);
    expect(emit).toHaveBeenCalledOnce();
  });

  it('過期的條碼不能核銷，也不留下紀錄', async () => {
    const { token } = await service.issue('amy');
    vi.setSystemTime(new Date('2026-12-24T04:01:06Z'));

    await expect(redeem(token)).rejects.toMatchObject(
      rejectsWith('memberBarcodeExpired'),
    );
    expect(await count('member_barcode_redemption')).toBe(0);
  });

  it('重設後舊條碼立即失效，新條碼可用', async () => {
    const { token } = await service.issue('amy');
    const renewed = await service.reset('amy');

    await expect(redeem(token)).rejects.toMatchObject(
      rejectsWith('memberBarcodeInvalid'),
    );
    await expect(redeem(renewed.token)).resolves.toMatchObject({
      memberName: '王*美',
    });
  });

  it.each([
    ['永久', 'null', false],
    ['還沒到期', `'2026-12-25T00:00:00'`, false],
    ['已到期', `'2026-12-23T00:00:00'`, true],
  ])('停權%s的會員', async (_, banExpires, allowed) => {
    const { token } = await service.issue('amy');
    await client.exec(
      `update "user" set banned = true, ban_expires = ${banExpires} where id = 'amy'`,
    );

    if (allowed) await expect(redeem(token)).resolves.toBeDefined();
    else
      await expect(redeem(token)).rejects.toMatchObject(
        rejectsWith('memberBarcodeInvalid'),
      );
    expect(await count('member_barcode_redemption')).toBe(allowed ? 1 : 0);
  });

  it('只有本人查得到條碼已使用與門市', async () => {
    const { nonce, token } = await service.issue('amy');
    const unused = { usedAt: null, organizationName: null };
    expect(await service.status('amy', nonce)).toEqual(unused);

    await redeem(token);

    expect(await service.status('amy', nonce)).toEqual({
      usedAt: expect.any(Date) as Date,
      organizationName: 'Biru',
    });
    expect(await service.status('bo', nonce)).toEqual(unused);
  });
});
