import type { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';
import { CouponPaginationQueryDto } from './dto/coupon-pagination-query.dto.js';

describe('CouponsService 分頁同值排序', () => {
  const createdAt = new Date('2026-11-01T00:00:00Z');
  const ids = ['a', 'b', 'c', 'd', 'e'];

  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    await client.query(
      `insert into "user" (id, name, email, first_name) values ('member', 'member', 'member@example.com', 'member')`,
    );
    await db.insert(coupon).values(
      ids.map((id) => ({
        code: `CODE-${id}`,
        createdAt,
        discountType: 'fixed' as const,
        discountValue: '50',
        id,
      })),
    );
    await db.insert(userCoupon).values(
      ids.map((id) => ({
        couponId: 'a',
        createdAt,
        id,
        source: 'spend' as const,
        userId: 'member',
      })),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('券列表建立時間相同時以 id 決定順序，分頁不重複也不漏', async () => {
    const page = async (offset: number) =>
      (await service.findAll({ limit: 2, offset })).data.map(({ id }) => id);

    expect([
      ...(await page(0)),
      ...(await page(2)),
      ...(await page(4)),
    ]).toEqual(['e', 'd', 'c', 'b', 'a']);
  });

  it('領取名單發放時間相同時以 id 決定順序，分頁不重複也不漏', async () => {
    const page = async (offset: number) =>
      (
        await service.findRecipients('a', {
          limit: 2,
          offset,
          sortBy: 'source',
          sortDirection: 'asc',
        })
      ).data.map(({ id }) => id);

    expect([
      ...(await page(0)),
      ...(await page(2)),
      ...(await page(4)),
    ]).toEqual(['e', 'd', 'c', 'b', 'a']);
  });
});

describe('CouponsService 券列表的 grantable', () => {
  const base = { discountType: 'fixed' as const, discountValue: '50' };

  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    await client.query(
      `insert into "user" (id, name, email, first_name) values ('member', 'member', 'member@example.com', 'member')`,
    );
    await db
      .insert(coupon)
      .values(
        [
          { id: 'open' },
          { id: 'inactive', isActive: false },
          { id: 'expired', validThrough: new Date(Date.now() - 1000) },
          { id: 'upcoming', validFrom: new Date(Date.now() + 86_400_000) },
          { id: 'redeemed-out', totalLimit: 1, usedCount: 1 },
          { id: 'reserved-out', totalLimit: 1 },
          { id: 'one-left', totalLimit: 2, usedCount: 1 },
          { applicableOrganizationIds: ['org'], id: 'exclusive' },
          { applicableOrganizationIds: ['org', 'other'], id: 'shared' },
        ].map((row) => ({ ...base, code: row.id, ...row })),
      );
    await db.insert(userCoupon).values([
      {
        couponId: 'reserved-out',
        id: 'held',
        source: 'granted',
        userId: 'member',
      },
      {
        couponId: 'one-left',
        id: 'used',
        source: 'granted',
        usedAt: new Date(),
        userId: 'member',
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const grantableIds = async (organizationId?: string) =>
    (await service.findAll({ limit: 100, offset: 0 }, organizationId)).data
      .filter(({ grantable }) => grantable)
      .map(({ id }) => id)
      .sort();

  it('停用、過期、已發完的券不可發放，已使用的券不再佔名額', async () => {
    await expect(grantableIds()).resolves.toEqual([
      'exclusive',
      'one-left',
      'open',
      'shared',
      'upcoming',
    ]);
  });

  it('門市列表只有本店專屬券可發放', async () => {
    await expect(grantableIds('org')).resolves.toEqual(['exclusive']);
  });

  it('列表標示可發放的券，發放不會因券的狀態被拒', async () => {
    for (const id of await grantableIds())
      await expect(
        service.grant(id, 'nobody@example.com', 'admin'),
      ).rejects.toMatchObject({ response: { code: 'memberNotFound' } });
  });
});

describe('CouponsService 空值排序', () => {
  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    await client.query(
      `insert into "user" (id, name, email, first_name) values ('member', 'member', 'member@example.com', 'member')`,
    );
    await db.insert(coupon).values(
      [
        { id: 'free', perUserLimit: null, pointsCost: null, validFrom: null },
        {
          id: 'cheap',
          perUserLimit: 1,
          pointsCost: 10,
          validFrom: new Date('2026-10-01T00:00:00Z'),
        },
        {
          id: 'dear',
          perUserLimit: 5,
          pointsCost: 90,
          validFrom: new Date('2026-11-01T00:00:00Z'),
        },
      ].map(({ id, perUserLimit, pointsCost, validFrom }) => ({
        code: `CODE-${id}`,
        discountType: 'fixed' as const,
        discountValue: '50',
        id,
        perUserLimit,
        pointsCost,
        validFrom,
      })),
    );
    await db.insert(userCoupon).values(
      [
        { id: 'unused', usedAt: null },
        { id: 'early', usedAt: new Date('2026-11-01T00:00:00Z') },
        { id: 'late', usedAt: new Date('2026-11-02T00:00:00Z') },
      ].map(({ id, usedAt }) => ({
        couponId: 'free',
        id,
        source: 'spend' as const,
        usedAt,
        userId: 'member',
      })),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it.each([
    ['asc', ['cheap', 'dear', 'free']],
    ['desc', ['dear', 'cheap', 'free']],
  ] as const)(
    '券列表依點數排序時沒設點數的排最後（%s）',
    async (sortDirection, ids) => {
      const { data } = await service.findAll({
        sortBy: 'pointsCost',
        sortDirection,
      });

      expect(data.map(({ id }) => id)).toEqual(ids);
    },
  );

  it.each([
    ['asc', ['cheap', 'dear', 'free']],
    ['desc', ['free', 'dear', 'cheap']],
  ] as const)(
    '券列表依每人限領排序時不限次數視為最大（%s）',
    async (sortDirection, ids) => {
      const { data } = await service.findAll({
        sortBy: 'perUserLimit',
        sortDirection,
      });

      expect(data.map(({ id }) => id)).toEqual(ids);
    },
  );

  it.each([
    ['asc', ['free', 'cheap', 'dear']],
    ['desc', ['dear', 'cheap', 'free']],
  ] as const)(
    '券列表依生效時間排序時沒有起始時間視為最早（%s）',
    async (sortDirection, ids) => {
      const { data } = await service.findAll({
        sortBy: 'validFrom',
        sortDirection,
      });

      expect(data.map(({ id }) => id)).toEqual(ids);
    },
  );

  it.each([
    ['asc', ['early', 'late', 'unused']],
    ['desc', ['late', 'early', 'unused']],
  ] as const)(
    '領取名單依使用時間排序時未使用的排最後（%s）',
    async (sortDirection, ids) => {
      const { data } = await service.findRecipients('free', {
        sortBy: 'usedAt',
        sortDirection,
      });

      expect(data.map(({ id }) => id)).toEqual(ids);
    },
  );
});

describe('CouponsService 依到期日、總量與折扣類型篩選排序', () => {
  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    await db.insert(coupon).values(
      [
        {
          discountType: 'percentage' as const,
          id: 'open',
          totalLimit: null,
          validThrough: null,
        },
        {
          discountType: 'fixed' as const,
          id: 'soon',
          totalLimit: 10,
          validThrough: new Date('2026-11-10T00:00:00Z'),
        },
        {
          discountType: 'fixed' as const,
          id: 'later',
          totalLimit: 100,
          validThrough: new Date('2026-12-31T00:00:00Z'),
        },
      ].map((row) => ({ ...row, code: `CODE-${row.id}`, discountValue: '10' })),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const ids = async (query: CouponPaginationQueryDto) =>
    (await service.findAll(query)).data.map(({ id }) => id);

  it.each([
    ['asc', ['soon', 'later', 'open']],
    ['desc', ['open', 'later', 'soon']],
  ] as const)(
    '券列表依到期時間排序時沒有到期時間視為最晚（%s）',
    async (sortDirection, expected) => {
      await expect(
        ids({ sortBy: 'validThrough', sortDirection }),
      ).resolves.toEqual(expected);
    },
  );

  it.each([
    ['asc', ['soon', 'later', 'open']],
    ['desc', ['open', 'later', 'soon']],
  ] as const)(
    '券列表依總量排序時不限總量視為最大（%s）',
    async (sortDirection, expected) => {
      await expect(
        ids({ sortBy: 'totalLimit', sortDirection }),
      ).resolves.toEqual(expected);
    },
  );

  it.each([
    ['asc', ['soon', 'later', 'open']],
    ['desc', ['open', 'soon', 'later']],
  ] as const)('券列表依折扣類型排序（%s）', async (sortDirection, expected) => {
    const query = plainToInstance(CouponPaginationQueryDto, {
      sortBy: 'discountType',
      sortDirection,
    });

    await expect(validate(query)).resolves.toEqual([]);
    await expect(ids(query)).resolves.toEqual(expected);
  });

  it('券列表依到期時間篩選，沒有到期時間的不算到期', async () => {
    await expect(
      ids({
        filterField: 'validThrough',
        filterOperator: 'before',
        filterValue: '2026-12-01',
      }),
    ).resolves.toEqual(['soon']);
    await expect(
      ids({ filterField: 'validThrough', filterOperator: 'isEmpty' }),
    ).resolves.toEqual(['open']);
  });

  it('券列表依總量篩選', async () => {
    await expect(
      ids({
        filterField: 'totalLimit',
        filterOperator: '>=',
        filterValue: '50',
      }),
    ).resolves.toEqual(['later']);
  });

  it('券列表快速搜尋比對總量', async () => {
    await expect(ids({ quickFilterValue: '100' })).resolves.toEqual(['later']);
  });

  it('券列表依折扣類型篩選', async () => {
    await expect(
      ids({
        filterField: 'discountType',
        filterOperator: 'is',
        filterValue: 'percentage',
      }),
    ).resolves.toEqual(['open']);
  });
});

describe('CouponsService 依適用門市排序', () => {
  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    for (const [id, createdAt] of [
      ['alpha', '2026-01-01T00:00:00Z'],
      ['beta', '2026-02-01T00:00:00Z'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, $2, 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, createdAt],
      );
    await db.insert(coupon).values([
      {
        applicableOrganizationIds: ['beta', 'alpha'],
        code: 'both',
        discountType: 'fixed',
        discountValue: '50',
        id: 'both',
      },
      {
        applicableOrganizationIds: ['beta'],
        code: 'beta-only',
        discountType: 'fixed',
        discountValue: '50',
        id: 'beta-only',
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('排序鍵依門市建立順序組成，不看券上選取門市的順序', async () => {
    const { data } = await service.findAll({
      sortBy: 'applicableOrganizationIds',
      sortDirection: 'asc',
    });

    expect(data.map(({ id }) => id)).toEqual(['both', 'beta-only']);
  });
});

describe('CouponsService 門市範圍的券列表', () => {
  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    for (const id of ['biru', 'zeta'])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id],
      );
    await db.insert(coupon).values([
      {
        applicableOrganizationIds: ['biru', 'zeta'],
        code: 'shared',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        discountType: 'fixed',
        discountValue: '50',
        id: 'shared',
      },
      {
        applicableOrganizationIds: ['biru'],
        code: 'exclusive',
        createdAt: new Date('2026-11-02T00:00:00Z'),
        discountType: 'fixed',
        discountValue: '50',
        id: 'exclusive',
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('不依成員看不到的他店店名排序適用店家，維持預設排序', async () => {
    const { data } = await service.findAllForOrganization('biru', {
      sortBy: 'applicableOrganizationIds',
      sortDirection: 'desc',
    });

    expect(data.map(({ id }) => id)).toEqual(['exclusive', 'shared']);
  });
});

describe('CouponsService 券列表的品項與分類名稱', () => {
  let client: PGlite;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );

    await db.insert(schema.catalogSection).values({
      id: 'coffee',
      name: { 'zh-TW': '咖啡' },
    });
    await db.insert(schema.catalogItem).values({
      catalogSectionId: 'coffee',
      id: 'catalog-latte',
      name: { 'zh-TW': '拿鐵' },
    });
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');`,
    );
    // 舊表的名稱已過時，名稱要從目錄讀
    await db.insert(schema.menuItem).values({
      catalogItemId: 'catalog-latte',
      id: 'latte',
      menuId: 'menu',
      name: { 'zh-TW': '舊名稱' },
    });
    await db.insert(coupon).values({
      code: 'LATTE',
      discountType: 'fixed',
      discountValue: '10',
      id: 'latte-coupon',
      menuItemIds: ['latte', 'gone'],
      menuSectionIds: ['coffee'],
      scope: 'item',
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('品項名稱讀上架列對到的目錄品項，分類名稱讀目錄分類；找不到時顯示 id', async () => {
    const { data } = await service.findAll({ lang: 'zh-TW' });

    expect(data).toMatchObject([
      { menuItemNames: ['拿鐵', 'gone'], menuSectionNames: ['咖啡'] },
    ]);
  });

  it.each([
    ['拿鐵', 1],
    ['咖啡', 1],
    ['舊名稱', 0],
  ])('搜尋「%s」比對目錄名稱，找到 %i 張', async (quickFilterValue, total) => {
    const { data } = await service.findAll({
      lang: 'zh-TW',
      quickFilterValue,
    });

    expect(data).toHaveLength(total);
  });

  it('依目錄的品項與分類名稱排序', async () => {
    await client.exec(
      `insert into catalog_section (id, name) values ('dessert', '{"zh-TW":"A 甜點"}');
       insert into catalog_item (id, catalog_section_id, name) values ('catalog-cake', 'dessert', '{"zh-TW":"A 蛋糕"}');
       insert into menu_item (id, menu_id, catalog_item_id, name) values ('cake', 'menu', 'catalog-cake', '{"zh-TW":"舊蛋糕"}');
       insert into coupon (id, code, discount_type, discount_value, scope, menu_item_ids, menu_section_ids, created_at) values
         ('cake-coupon', 'CAKE', 'fixed', 10, 'item', array['cake'], array['dessert'], '2020-01-01');`,
    );

    for (const sortBy of ['menuItemIds', 'menuSectionIds'] as const) {
      const { data } = await service.findAll({
        lang: 'zh-TW',
        sortBy,
        sortDirection: 'asc',
      });

      expect(data.map(({ id }) => id)).toEqual(['cake-coupon', 'latte-coupon']);
    }
  });
});
