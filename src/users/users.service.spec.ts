import { PGlite } from '@electric-sql/pglite';
import { NotFoundException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { imageVersion } from '../images/image-url.js';

import { UsersService } from './users.service.js';

vi.mock('../auth/deletion-guards.js', () => ({
  getDeletableUserIds: () => Promise.resolve(new Set<string>()),
}));

describe('UsersService.listUsers filters', () => {
  let client: PGlite;
  let service: UsersService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new UsersService(db as unknown as DrizzleDB);

    const day = 24 * 60 * 60 * 1000;
    await db.insert(schema.user).values([
      {
        id: 'active',
        name: 'Active',
        email: 'active@example.com',
        firstName: 'A',
        emailVerified: true,
        phoneNumber: '+886912345678',
        role: 'user',
      },
      {
        id: 'legacy',
        name: 'Legacy',
        email: 'legacy@example.com',
        firstName: 'A',
        banned: null,
      },
      {
        id: 'forever',
        name: 'Forever',
        email: 'forever@example.com',
        firstName: 'A',
        banned: true,
        role: 'admin',
      },
      {
        id: 'expired',
        name: 'Expired',
        email: 'expired@example.com',
        firstName: 'A',
        banned: true,
        banExpires: new Date(Date.now() - day),
      },
      {
        id: 'until',
        name: 'Until',
        email: 'until@example.com',
        firstName: 'A',
        banned: true,
        banExpires: new Date(Date.now() + day),
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const idsOf = async (query: Record<string, unknown>) =>
    (
      await service.listUsers({
        limit: 10,
        ...query,
      } as Parameters<UsersService['listUsers']>[0])
    ).data
      .map(({ id }) => id)
      .sort();

  it.each([
    ['is', 'true', ['forever', 'until']],
    ['is', 'false', ['active', 'expired', 'legacy']],
    ['not', 'true', ['active', 'expired', 'legacy']],
    ['not', 'false', ['forever', 'until']],
  ] as const)(
    '停權欄位 %s %s 把過期的停權算成使用中',
    async (filterOperator, filterValue, expected) => {
      expect(
        await idsOf({ filterField: 'banned', filterOperator, filterValue }),
      ).toEqual(expected);
    },
  );

  it.each([
    ['true', ['forever', 'until']],
    ['false', ['active', 'expired', 'legacy']],
  ] as const)('快速搜尋 banned:%s 與停權欄位一致', async (value, expected) => {
    expect(
      await idsOf({
        quickFilterEnums: [`banned:${value}`],
        quickFilterValue: 'zzz-no-text-match',
      }),
    ).toEqual(expected);
  });

  it.each(['0912345678', '0912-345-678', '0912', '+886 912 345 678', '345678'])(
    '快速搜尋電話 %s 找得到存成 E.164 的會員，並回傳電話',
    async (quickFilterValue) => {
      const { data } = await service.listUsers({
        limit: 10,
        quickFilterValue,
      } as Parameters<UsersService['listUsers']>[0]);

      expect(data.map(({ id, phoneNumber }) => [id, phoneNumber])).toEqual([
        ['active', '+886912345678'],
      ]);
    },
  );

  it('電話欄位的篩選接受國內寫法，沒填電話的排在最後', async () => {
    expect(
      await idsOf({
        filterField: 'phoneNumber',
        filterOperator: 'equals',
        filterValue: '0912-345-678',
      }),
    ).toEqual(['active']);

    const { data } = await service.listUsers({
      limit: 10,
      sortBy: 'phoneNumber',
      sortDirection: 'desc',
    } as Parameters<UsersService['listUsers']>[0]);
    expect(data[0].id).toBe('active');
  });

  it('角色不是 admin 時包含沒有角色的舊帳號', async () => {
    expect(
      await idsOf({
        filterField: 'role',
        filterOperator: 'not',
        filterValue: 'admin',
      }),
    ).toEqual(['active', 'expired', 'legacy', 'until']);
  });

  it('依停權排序時，過期的停權和使用中排在一起', async () => {
    const { data } = await service.listUsers({
      limit: 10,
      sortBy: 'banned',
      sortDirection: 'desc',
    } as Parameters<UsersService['listUsers']>[0]);

    expect(data.map(({ id }) => id)).toEqual([
      'forever',
      'until',
      'active',
      'expired',
      'legacy',
    ]);
  });

  it('可依 email 是否已驗證篩選、快速搜尋與排序，並回傳驗證狀態', async () => {
    const unverified = ['expired', 'forever', 'legacy', 'until'];

    expect(
      await idsOf({
        filterField: 'emailVerified',
        filterOperator: 'is',
        filterValue: 'false',
      }),
    ).toEqual(unverified);
    expect(
      await idsOf({
        quickFilterEnums: ['emailVerified:false'],
        quickFilterValue: 'zzz-no-text-match',
      }),
    ).toEqual(unverified);

    const { data } = await service.listUsers({
      limit: 1,
      sortBy: 'emailVerified',
      sortDirection: 'desc',
    } as Parameters<UsersService['listUsers']>[0]);
    expect(data).toEqual([
      expect.objectContaining({ id: 'active', emailVerified: true }),
    ]);
  });

  it('同值排序以 id 決定順序，分頁不重複也不漏', async () => {
    const page = async (offset: number) =>
      (
        await service.listUsers({
          limit: 2,
          offset,
          sortBy: 'emailSubscribed',
          sortDirection: 'asc',
        } as Parameters<UsersService['listUsers']>[0])
      ).data.map(({ id }) => id);

    expect([
      ...(await page(0)),
      ...(await page(2)),
      ...(await page(4)),
    ]).toEqual(['active', 'expired', 'forever', 'legacy', 'until']);
  });
});

describe('UsersService 頭像', () => {
  let client: PGlite;
  let service: UsersService;
  const image = 'data:image/webp;base64,UklGRg==';
  const url = 'https://lh3.googleusercontent.com/a/avatar';

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new UsersService(db as unknown as DrizzleDB);

    await db.insert(schema.user).values([
      {
        id: 'data',
        name: 'Data',
        email: 'data@example.com',
        firstName: 'A',
        image,
        lang: 'en',
      },
      {
        id: 'https',
        name: 'Https',
        email: 'https@example.com',
        firstName: 'A',
        image: url,
      },
      { id: 'none', name: 'None', email: 'none@example.com', firstName: 'A' },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('列表不回 image，改回頭像端點或原本的 https 網址', async () => {
    const { data } = await service.listUsers({
      limit: 10,
      sortBy: 'email',
      sortDirection: 'asc',
    } as Parameters<UsersService['listUsers']>[0]);

    expect(data).toEqual([
      expect.objectContaining({
        id: 'data',
        imageUrl: `/api/users/data/image/${imageVersion(image)}.webp`,
        lang: 'en',
      }),
      expect.objectContaining({ id: 'https', imageUrl: url, lang: 'zh-TW' }),
      expect.objectContaining({ id: 'none', imageUrl: null, lang: 'zh-TW' }),
    ]);
    expect(Object.keys(data[0]).sort()).toEqual([
      'banExpires',
      'banReason',
      'banned',
      'bio',
      'createdAt',
      'deletable',
      'email',
      'emailSubscribed',
      'emailVerified',
      'firstName',
      'hasSession',
      'id',
      'imageUrl',
      'lang',
      'lastName',
      'name',
      'phoneNumber',
      'role',
    ]);
  });

  it.each([
    [imageVersion(image), 'webp', true],
    ['0123456789abcdef', 'webp', false],
    [imageVersion(image), 'png', false],
  ])(
    '版本 %s、副檔名 %s 時回目前的頭像，current 為 %s',
    async (version, extension, current) => {
      expect(
        await service.findImage({ id: 'data', version, extension }),
      ).toEqual({
        current,
        mimeType: 'image/webp',
        data: Buffer.from('UklGRg==', 'base64'),
      });
    },
  );

  it.each(['https', 'none', 'missing'])(
    '%s 沒有存在資料庫的頭像時回 404',
    async (id) => {
      await expect(
        service.findImage({
          id,
          version: imageVersion(image),
          extension: 'webp',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    },
  );
});

describe('UsersService.getStats', () => {
  let client: PGlite;
  let service: UsersService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new UsersService(db as unknown as DrizzleDB);

    await db.insert(schema.user).values(
      [true, false, false].map((emailSubscribed, index) => ({
        id: `u${index}`,
        name: `U${index}`,
        email: `u${index}@example.com`,
        firstName: 'A',
        emailSubscribed,
      })),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('回傳全部使用者數與訂閱行銷信的人數', async () => {
    await expect(
      service.getStats({
        since: '2026-11-01T00:00:00+08:00',
        bucketUnit: 'month',
        bucketSize: 1,
        bucketCount: 1,
      }),
    ).resolves.toMatchObject({ total: 3, subscribed: 1 });
  });
});

describe('UsersService.listUserSessions', () => {
  let client: PGlite;
  let service: UsersService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new UsersService(db as unknown as DrizzleDB);

    await db.insert(schema.user).values([
      {
        id: 'member',
        name: 'Member',
        email: 'member@example.com',
        firstName: 'M',
      },
      {
        id: 'admin',
        name: 'Admin',
        email: 'admin@example.com',
        firstName: 'A',
        role: 'admin',
      },
    ]);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await db.insert(schema.session).values([
      {
        id: 'own',
        token: 'own',
        userId: 'member',
        expiresAt,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date(),
      },
      {
        id: 'impersonated',
        token: 'impersonated',
        userId: 'member',
        impersonatedBy: 'admin',
        expiresAt,
        createdAt: new Date('2026-12-02T00:00:00Z'),
        updatedAt: new Date(),
      },
      {
        id: 'deleted-impersonator',
        token: 'deleted-impersonator',
        userId: 'member',
        impersonatedBy: 'gone',
        expiresAt,
        createdAt: new Date('2026-12-03T00:00:00Z'),
        updatedAt: new Date(),
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('模擬登入的 session 帶回模擬者的姓名與 email', async () => {
    const { data, total } = await service.listUserSessions('member', {});

    expect(total).toBe(3);
    expect(
      data.map(({ id, impersonatorName, impersonatorEmail }) => ({
        id,
        impersonatorName,
        impersonatorEmail,
      })),
    ).toEqual([
      {
        id: 'deleted-impersonator',
        impersonatorName: null,
        impersonatorEmail: null,
      },
      {
        id: 'impersonated',
        impersonatorName: 'Admin',
        impersonatorEmail: 'admin@example.com',
      },
      { id: 'own', impersonatorName: null, impersonatorEmail: null },
    ]);
  });

  it('以畫面顯示的裝置名稱搜尋、篩選與排序', async () => {
    const userAgents = {
      own: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      impersonated:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    };
    for (const [id, userAgent] of Object.entries(userAgents))
      await client.query(`update session set user_agent = $1 where id = $2`, [
        userAgent,
        id,
      ]);
    const idsOf = async (
      query: Parameters<UsersService['listUserSessions']>[1],
    ) =>
      (await service.listUserSessions('member', query)).data.map(
        ({ id }) => id,
      );

    expect(await idsOf({ quickFilterValue: 'ios' })).toEqual(['own']);
    expect(await idsOf({ quickFilterValue: 'Edge · Windows' })).toEqual([
      'impersonated',
    ]);
    expect(await idsOf({ quickFilterValue: 'AppleWebKit' })).toEqual([]);
    expect(
      await idsOf({
        filterField: 'userAgent',
        filterOperator: 'doesNotContain',
        filterValue: 'iOS',
      }),
    ).toEqual(['deleted-impersonator', 'impersonated']);
    expect(
      await idsOf({
        filterField: 'userAgent',
        filterOperator: 'equals',
        filterValue: 'Mobile Safari · iOS',
      }),
    ).toEqual(['own']);
    expect(await idsOf({ sortBy: 'userAgent', sortDirection: 'asc' })).toEqual([
      'impersonated',
      'own',
      'deleted-impersonator',
    ]);
    expect(
      (await service.listUserSessions('member', { quickFilterValue: 'ios' }))
        .data[0].userAgent,
    ).toBe(userAgents.own);
  });
});
