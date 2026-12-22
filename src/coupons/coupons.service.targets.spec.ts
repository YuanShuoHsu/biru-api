import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import { coupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

describe('CouponsService 顧客看到的品項券限制', () => {
  const base = {
    discountType: 'fixed' as const,
    discountValue: '50',
    isClaimable: true,
  };
  const limits = {
    maxDiscountedQuantity: 2,
    menuItemNames: ['美式', '拿鐵'],
    menuSectionNames: ['甜點'],
    requiredMenuSectionNames: ['餐點'],
  };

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

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name) values ('a', 'A', 'a@example.com', 'A'), ('b', 'B', 'b@example.com', 'B')`,
    );
    await db.insert(catalogSection).values([
      { id: 'dessert', name: { 'zh-TW': '甜點', en: 'Desserts' } },
      { id: 'food', name: { 'zh-TW': '餐點', en: 'Food' } },
    ]);
    await db.insert(catalogItem).values([
      { id: 'latte', name: { 'zh-TW': '拿鐵', en: 'Latte' } },
      { id: 'americano', name: { 'zh-TW': '美式' } },
      { id: 'sandwich', catalogSectionId: 'food', name: { 'zh-TW': '三明治' } },
    ]);
    await client.exec(
      `insert into menu (id, organization_id, name) values ('menu', 'org', '{}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('org-latte', 'menu', 'latte'), ('org-sandwich', 'menu', 'sandwich')`,
    );
    await db.insert(coupon).values([
      {
        ...base,
        code: 'ITEM',
        id: 'item',
        isPublic: true,
        maxDiscountedQuantity: 2,
        menuItemIds: ['americano', 'deleted-item', 'latte'],
        menuSectionIds: ['dessert', 'deleted-section'],
        requiredMenuSectionIds: ['food'],
        scope: 'item',
      },
      {
        ...base,
        code: 'GONE',
        id: 'gone',
        menuItemIds: ['deleted-item'],
        requiredMenuSectionIds: ['deleted-section'],
        scope: 'item',
      },
      {
        ...base,
        code: 'EMPTY',
        id: 'empty',
        menuItemIds: ['latte'],
        requiredMenuSectionIds: [],
        scope: 'item',
      },
      { ...base, code: 'ORDER', id: 'order', menuItemIds: ['latte'] },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const claimableById = async () =>
    new Map((await service.getAllClaimable('b')).map((c) => [c.id, c]));

  it('依設定順序回傳名稱，略過目錄裡已刪除的', async () => {
    const claimable = await claimableById();

    expect(claimable.get('item')).toMatchObject(limits);
    expect(claimable.get('gone')).toMatchObject({
      maxDiscountedQuantity: null,
      menuItemNames: [],
      menuSectionNames: null,
      requiredMenuSectionNames: [],
    });
  });

  it('需同時點購的分類存成空陣列代表沒有條件，回 null', async () => {
    expect((await claimableById()).get('empty')).toMatchObject({
      menuItemNames: ['拿鐵'],
      requiredMenuSectionNames: null,
    });
  });

  it('依請求語言回傳名稱，沒有該語言時用預設語言', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as I18nContext);

    expect((await claimableById()).get('item')).toMatchObject({
      menuItemNames: ['美式', 'Latte'],
      menuSectionNames: ['Desserts'],
      requiredMenuSectionNames: ['Food'],
    });
  });

  it('整筆訂單的券不帶限制欄位', async () => {
    const found = (await claimableById()).get('order');

    for (const key of Object.keys(limits))
      expect(found).not.toHaveProperty(key);
  });

  it('門市可領取、領取、錢包與結帳可用券都帶同樣的限制', async () => {
    expect(await service.getClaimable('biru', null)).toContainEqual(
      expect.objectContaining({ id: 'item', ...limits }),
    );
    expect(await service.getAvailable('biru', null)).toEqual([
      expect.objectContaining({ id: 'item', ...limits }),
    ]);

    expect((await service.claim('item', 'a')).coupon).toMatchObject(limits);
    expect((await service.getAllMine('a'))[0].coupon).toMatchObject(limits);
    expect((await service.getMine('biru', 'a'))[0].coupon).toMatchObject(
      limits,
    );
    expect(await service.getAvailable('biru', 'a')).toEqual([
      expect.objectContaining({ id: 'item', ...limits }),
    ]);
  });

  it('後台列表仍以 id 標示已刪除的品項與分類', async () => {
    const { data } = await service.findAll({ limit: 100, offset: 0 });

    expect(data.find(({ id }) => id === 'item')).toMatchObject({
      menuItemNames: ['美式', 'deleted-item', '拿鐵'],
      menuSectionNames: ['甜點', 'deleted-section'],
    });
  });
});
