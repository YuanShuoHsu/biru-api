import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  FakeImageStorageService,
  storedImageUrl,
} from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import { seedStoreMenu } from '../../test/store-menu.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import { catalogItem } from '../db/schema/catalog.js';
import { menu, modifier, offer } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { businessDayOf } from '../inventory/offer-daily-limit.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import type { UpdateOfferDto } from './dto/update-offer.dto.js';
import type {
  UpdateModifierAvailabilityDto,
  UpdateOfferAvailabilityDto,
} from './dto/update-offer-availability.dto.js';
import { MenusService } from './menus.service.js';

const defaultBusinessDay = businessDayOf(openingCalendar(null, []));

const ORG = 'org';

const DRINKS = [
  { id: 'latte', name: { en: 'Latte', 'zh-TW': '拿鐵' } },
  { id: 'americano', name: { en: 'Americano', 'zh-TW': '美式' } },
  { id: 'mocha', name: { 'zh-TW': '摩卡' } },
];

describe('MenusService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: MenusService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new MenusService(
      db as unknown as DrizzleDB,
      {
        costsOf: () => Promise.resolve(new Map()),
      } as unknown as RecipesService,
      new FakeImageStorageService(),
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } });
    await seedStoreMenu(db as unknown as DrizzleDB, {
      items: DRINKS.map((row) => ({ ...row, menuId: 'menu' })),
      modifierGroups: [{ id: 'extras', displayName: { 'zh-TW': '加料' } }],
      modifiers: [
        {
          id: 'jelly',
          menuId: 'menu',
          catalogModifierGroupId: 'extras',
          displayName: { 'zh-TW': '仙草' },
        },
      ],
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('單筆品項的名稱取自目錄', async () => {
    await expect(service.menuItem({ id: 'mocha' }, ORG)).resolves.toMatchObject(
      { catalogItemId: 'mocha', name: { 'zh-TW': '摩卡' } },
    );
  });

  describe('missing records', () => {
    it.each([
      {
        code: 'menuNotFound',
        run: () => service.updateMenu({ where: { id: 'missing' }, data: {} }),
      },
      {
        code: 'menuItemNotFound',
        run: () => service.deleteMenuItem({ id: 'missing' }),
      },
    ])('單筆更新或刪除的列已不存在時回 404：$code', async ({ code, run }) => {
      await expect(run()).rejects.toMatchObject({
        response: { code },
        status: 404,
      });
    });
  });

  describe('優惠價期間', () => {
    const endsBeforeStart = {
      price: '80',
      validFrom: '2025-06-02',
      validThrough: '2025-06-01',
    };

    it('更新時結束日早於開始日回 400', async () => {
      const rejected = {
        response: { code: 'promoDateRangeInvalid' },
        status: 400,
      };
      await expect(
        service.updateOffer({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { priceSpecification: endsBeforeStart },
        }),
      ).rejects.toMatchObject(rejected);
    });

    it('品項的更新帶的優惠價結束日早於開始日時回 400', async () => {
      const rejected = {
        response: { code: 'promoDateRangeInvalid' },
        status: 400,
      };
      const offerData = { price: '100', priceSpecification: endsBeforeStart };
      await expect(
        service.updateMenuItem({
          where: { id: 'latte' },
          organizationId: ORG,
          data: { offer: offerData },
        }),
      ).rejects.toMatchObject(rejected);
    });

    it('同一天開始與結束可以存', async () => {
      await db
        .insert(offer)
        .values({ id: 'latte-offer', menuItemId: 'latte', price: '100' });
      await expect(
        service.updateOffer({
          where: { id: 'latte-offer' },
          organizationId: ORG,
          data: {
            priceSpecification: {
              price: '80',
              validFrom: '2025-06-01',
              validThrough: '2025-06-01',
            },
          },
        }),
      ).resolves.toMatchObject({ menuItemId: 'latte' });
    });

    it.each([
      ['促銷價改得比原價高', { priceSpecification: { price: '1200' } }],
      ['原價改得比促銷價低', { price: '70' }],
    ])('%s時回 400，售價不變', async (_, data) => {
      const pricing = {
        price: '100',
        priceSpecification: { price: '80' },
      };
      await db.update(offer).set(pricing).where(eq(offer.menuItemId, 'latte'));

      for (const run of [
        () =>
          service.updateOffer({
            where: { id: 'latte-offer' },
            organizationId: ORG,
            data,
          }),
        () =>
          service.updateMenuItem({
            where: { id: 'latte' },
            organizationId: ORG,
            data: { offer: data },
          }),
      ])
        await expect(run()).rejects.toMatchObject({
          response: { code: 'promoPriceAbovePrice' },
          status: 400,
        });

      await expect(
        db.query.offer.findFirst({ where: eq(offer.menuItemId, 'latte') }),
      ).resolves.toMatchObject({
        price: '100.00',
        priceSpecification: { price: '80' },
      });
    });
  });

  describe('下架權限', () => {
    const forbidden = { status: 403 };

    beforeAll(async () => {
      await db.insert(offer).values({
        id: 'americano-offer',
        menuItemId: 'americano',
        price: '60',
      });
    });

    const setOffer = (availability: 'InStock' | 'SoldOut' | 'Discontinued') =>
      db
        .update(offer)
        .set({ availability })
        .where(eq(offer.id, 'americano-offer'));
    const setModifier = (
      availability: 'InStock' | 'SoldOut' | 'Discontinued',
    ) =>
      db.update(modifier).set({ availability }).where(eq(modifier.id, 'jelly'));
    const updateOffer = (
      availability: 'InStock' | 'SoldOut' | 'Discontinued',
      canUpdateMenu: boolean,
    ) =>
      service.updateOfferAvailability({
        where: { id: 'americano-offer' },
        organizationId: ORG,
        data: { availability },
        canUpdateMenu,
      });
    const updateModifier = (
      availability: 'InStock' | 'SoldOut' | 'Discontinued',
      canUpdateMenu: boolean,
    ) =>
      service.updateCatalogModifierAvailability({
        catalogModifierId: 'jelly',
        organizationId: ORG,
        data: { availability },
        canUpdateMenu,
      });

    it('沒有 menu:update 時只能在供應中與售完之間切換', async () => {
      await setOffer('InStock');
      await setModifier('InStock');

      await expect(updateOffer('SoldOut', false)).resolves.toMatchObject({
        availability: 'SoldOut',
      });
      await expect(updateModifier('SoldOut', false)).resolves.toMatchObject({
        availability: 'SoldOut',
      });
      await expect(updateOffer('Discontinued', false)).rejects.toMatchObject(
        forbidden,
      );
      await expect(updateModifier('Discontinued', false)).rejects.toMatchObject(
        forbidden,
      );
    });

    it('沒有 menu:update 時不能把已下架的改回，維持下架則通過', async () => {
      await setOffer('Discontinued');
      await setModifier('Discontinued');

      await expect(updateOffer('InStock', false)).rejects.toMatchObject(
        forbidden,
      );
      await expect(updateModifier('SoldOut', false)).rejects.toMatchObject(
        forbidden,
      );
      await expect(updateOffer('Discontinued', false)).resolves.toMatchObject({
        availability: 'Discontinued',
      });
      await expect(
        updateModifier('Discontinued', false),
      ).resolves.toMatchObject({ availability: 'Discontinued' });
    });

    it('沒有 menu:update 時不能改已下架品項的剩餘數量', async () => {
      await setOffer('Discontinued');

      await expect(
        service.updateOfferAvailability({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data: { availability: 'Discontinued', inventoryLevel: { value: 5 } },
          canUpdateMenu: false,
        }),
      ).rejects.toMatchObject(forbidden);
    });

    it('只改剩餘數量時，保留別人剛標的售完', async () => {
      await setOffer('SoldOut');
      await setModifier('SoldOut');
      const data = { inventoryLevel: { value: 5 } };

      await expect(
        service.updateOfferAvailability({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data,
          canUpdateMenu: false,
        }),
      ).resolves.toMatchObject({
        availability: 'SoldOut',
        inventoryLevel: { value: 5 },
      });
      await expect(
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'jelly',
          organizationId: ORG,
          data,
          canUpdateMenu: true,
        }),
      ).resolves.toMatchObject({
        availability: 'SoldOut',
        inventoryLevel: { value: 5 },
      });
    });

    it('沒有 menu:update 時，沒帶供應狀態仍不能改已下架品項的剩餘數量，其他不變則通過', async () => {
      await setOffer('Discontinued');
      const update = (data: UpdateOfferAvailabilityDto) =>
        service.updateOfferAvailability({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data,
          canUpdateMenu: false,
        });

      await expect(
        update({ inventoryLevel: { value: 5 } }),
      ).rejects.toMatchObject(forbidden);
      await expect(update({})).resolves.toMatchObject({
        availability: 'Discontinued',
      });
    });

    it('沒有 menu:update 時不能改每日限量，送出與目前相同的值則通過', async () => {
      await setOffer('InStock');
      const updateDailyLimit = (dailyLimit: number | null) =>
        service.updateOfferAvailability({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data: { availability: 'InStock', dailyLimit },
          canUpdateMenu: false,
        });

      await expect(updateDailyLimit(5)).rejects.toMatchObject(forbidden);
      await expect(updateDailyLimit(null)).resolves.toMatchObject({
        dailyLimit: null,
      });
    });

    it('有 menu:update 時設定每日限量，今日剩餘以限量重算而非送來的數量', async () => {
      await setOffer('InStock');

      await expect(
        service.updateOfferAvailability({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data: {
            availability: 'InStock',
            dailyLimit: 8,
            inventoryLevel: { value: 3 },
          },
          canUpdateMenu: true,
        }),
      ).resolves.toMatchObject({
        dailyLimit: 8,
        dailyLimitResetOn: defaultBusinessDay.of(Date.now()),
        inventoryLevel: { value: 8 },
      });

      await expect(
        service.updateOffer({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data: { dailyLimit: null, inventoryLevel: { value: 2 } },
        }),
      ).resolves.toMatchObject({
        dailyLimit: null,
        dailyLimitResetOn: null,
        inventoryLevel: { value: 2 },
      });
    });

    it('選項：沒有 menu:update 時能改今日剩餘、不能改每日限量；有則以限量重算今日剩餘', async () => {
      await setModifier('InStock');
      const update = (
        data: UpdateModifierAvailabilityDto,
        canUpdateMenu: boolean,
      ) =>
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'jelly',
          organizationId: ORG,
          data,
          canUpdateMenu,
        });

      await expect(
        update(
          { availability: 'InStock', inventoryLevel: { value: 3 } },
          false,
        ),
      ).resolves.toMatchObject({ inventoryLevel: { value: 3 } });
      await expect(
        update({ availability: 'InStock', dailyLimit: 5 }, false),
      ).rejects.toMatchObject(forbidden);
      await expect(
        update(
          {
            availability: 'InStock',
            dailyLimit: 8,
            inventoryLevel: { value: 3 },
          },
          true,
        ),
      ).resolves.toMatchObject({
        dailyLimit: 8,
        dailyLimitResetOn: defaultBusinessDay.of(Date.now()),
        inventoryLevel: { value: 8 },
      });

      await expect(
        update({ dailyLimit: null, inventoryLevel: { value: 2 } }, true),
      ).resolves.toMatchObject({
        dailyLimit: null,
        dailyLimitResetOn: null,
        inventoryLevel: { value: 2 },
      });
    });

    it('整包更新只改送來的庫存欄位，沒送的剩餘數與單位保留現值、null 才清除', async () => {
      await setOffer('InStock');
      await db
        .update(offer)
        .set({ dailyLimit: null, inventoryLevel: { unitText: '杯', value: 5 } })
        .where(eq(offer.id, 'americano-offer'));
      const update = (inventoryLevel: UpdateOfferDto['inventoryLevel']) =>
        service.updateOffer({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data: { inventoryLevel },
        });

      await expect(update({ unitText: '份' })).resolves.toMatchObject({
        inventoryLevel: { unitText: '份', value: 5 },
      });
      await expect(update({ value: 3 })).resolves.toMatchObject({
        inventoryLevel: { unitText: '份', value: 3 },
      });
      await expect(update({ value: null })).resolves.toMatchObject({
        inventoryLevel: { unitText: '份' },
      });
      await expect(update({ unitText: null })).resolves.toMatchObject({
        inventoryLevel: null,
      });
      await update({ unitText: '杯', value: 5 });
      await expect(update(null)).resolves.toMatchObject({
        inventoryLevel: null,
      });
    });

    it('只改選項的剩餘數量時保留單位', async () => {
      await db
        .update(modifier)
        .set({ dailyLimit: null, inventoryLevel: { unitText: '份', value: 4 } })
        .where(eq(modifier.id, 'jelly'));
      await expect(
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'jelly',
          organizationId: ORG,
          data: { inventoryLevel: { value: 3 } },
          canUpdateMenu: true,
        }),
      ).resolves.toMatchObject({
        inventoryLevel: { unitText: '份', value: 3 },
      });
    });

    it('限購只能設在有每日限量的品項，且不能大於每日限量', async () => {
      await setOffer('InStock');
      const update = (data: UpdateOfferDto) =>
        service.updateOffer({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data,
        });
      const rejected = {
        response: { code: 'eligibleQuantityExceedsDailyLimit' },
      };

      await expect(
        update({ eligibleQuantity: { maxValue: 2 } }),
      ).rejects.toMatchObject(rejected);
      await expect(
        update({ dailyLimit: 5, eligibleQuantity: { maxValue: 6 } }),
      ).rejects.toMatchObject(rejected);
      await expect(
        update({ dailyLimit: 5, eligibleQuantity: { maxValue: 2 } }),
      ).resolves.toMatchObject({
        dailyLimit: 5,
        eligibleQuantity: { maxValue: 2 },
      });
      await expect(update({ dailyLimit: 1 })).rejects.toMatchObject(rejected);
      await expect(update({ dailyLimit: null })).rejects.toMatchObject(
        rejected,
      );
      await expect(
        update({ dailyLimit: null, eligibleQuantity: null }),
      ).resolves.toMatchObject({ dailyLimit: null, eligibleQuantity: null });
    });

    it('上架時設定的限購不能大於每日限量', async () => {
      await db
        .insert(catalogItem)
        .values({ id: 'cold-brew', name: { 'zh-TW': '冷萃' } });
      const list = (maxValue: number) =>
        service.createListing(ORG, {
          catalogItemId: 'cold-brew',
          offer: { dailyLimit: 5, eligibleQuantity: { maxValue } },
        });

      await expect(list(6)).rejects.toMatchObject({
        response: { code: 'eligibleQuantityExceedsDailyLimit' },
      });
      await expect(list(2)).resolves.toMatchObject({
        offer: { dailyLimit: 5, eligibleQuantity: { maxValue: 2 } },
      });
    });

    it('沒有 menu:update 時不能改限購，送出與目前相同的值則通過', async () => {
      await setOffer('InStock');
      await db
        .update(offer)
        .set({ dailyLimit: 5, eligibleQuantity: { maxValue: 2 } })
        .where(eq(offer.id, 'americano-offer'));
      const updateEligibleQuantity = (maxValue: number) =>
        service.updateOfferAvailability({
          where: { id: 'americano-offer' },
          organizationId: ORG,
          data: { availability: 'InStock', eligibleQuantity: { maxValue } },
          canUpdateMenu: false,
        });

      await expect(updateEligibleQuantity(3)).rejects.toMatchObject(forbidden);
      await expect(updateEligibleQuantity(2)).resolves.toMatchObject({
        eligibleQuantity: { maxValue: 2 },
      });

      await db
        .update(offer)
        .set({ dailyLimit: null, eligibleQuantity: null })
        .where(eq(offer.id, 'americano-offer'));
    });

    it('選項的限購比照品項：只能設在有每日限量的選項且不能大於它，沒有 menu:update 時不能改', async () => {
      await db
        .update(modifier)
        .set({ dailyLimit: null, eligibleQuantity: null })
        .where(eq(modifier.id, 'jelly'));
      const rejected = {
        response: { code: 'eligibleQuantityExceedsDailyLimit' },
      };
      const update = (data: UpdateModifierAvailabilityDto) =>
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'jelly',
          organizationId: ORG,
          data,
          canUpdateMenu: true,
        });
      const updateAvailability = (maxValue: number, canUpdateMenu: boolean) =>
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'jelly',
          organizationId: ORG,
          data: { availability: 'InStock', eligibleQuantity: { maxValue } },
          canUpdateMenu,
        });

      await expect(
        update({ eligibleQuantity: { maxValue: 2 } }),
      ).rejects.toMatchObject(rejected);
      await expect(
        update({ dailyLimit: 5, eligibleQuantity: { maxValue: 6 } }),
      ).rejects.toMatchObject(rejected);
      await expect(
        update({ dailyLimit: 5, eligibleQuantity: { maxValue: 2 } }),
      ).resolves.toMatchObject({
        dailyLimit: 5,
        eligibleQuantity: { maxValue: 2 },
      });
      await expect(update({ dailyLimit: null })).rejects.toMatchObject(
        rejected,
      );

      await expect(updateAvailability(3, false)).rejects.toMatchObject(
        forbidden,
      );
      await expect(updateAvailability(2, false)).resolves.toMatchObject({
        eligibleQuantity: { maxValue: 2 },
      });
      await expect(updateAvailability(6, true)).rejects.toMatchObject(rejected);
      await expect(updateAvailability(4, true)).resolves.toMatchObject({
        eligibleQuantity: { maxValue: 4 },
      });

      await expect(
        update({ dailyLimit: null, eligibleQuantity: null }),
      ).resolves.toMatchObject({ dailyLimit: null, eligibleQuantity: null });
    });

    it('有 menu:update 時可以下架與重新上架', async () => {
      await setOffer('InStock');
      await setModifier('InStock');

      await expect(updateOffer('Discontinued', true)).resolves.toMatchObject({
        availability: 'Discontinued',
      });
      await expect(updateModifier('Discontinued', true)).resolves.toMatchObject(
        { availability: 'Discontinued' },
      );
      await expect(updateOffer('InStock', true)).resolves.toMatchObject({
        availability: 'InStock',
      });
      await expect(updateModifier('InStock', true)).resolves.toMatchObject({
        availability: 'InStock',
      });
    });

    it('品項或選項不存在時回 404', async () => {
      await expect(
        service.updateOfferAvailability({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: false,
        }),
      ).rejects.toMatchObject({ response: { code: 'offerNotFound' } });
      await expect(
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'missing',
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: false,
        }),
      ).rejects.toMatchObject({
        response: { code: 'catalogModifierNotFound' },
      });
      await expect(
        service.updateOfferAvailability({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: true,
        }),
      ).rejects.toMatchObject({ response: { code: 'offerNotFound' } });
      await expect(
        service.updateCatalogModifierAvailability({
          catalogModifierId: 'missing',
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: true,
        }),
      ).rejects.toMatchObject({
        response: { code: 'catalogModifierNotFound' },
      });
    });
  });
});

describe('MenusService 列表的圖片網址', () => {
  let client: PGlite;
  let service: MenusService;
  const MENU_IMAGE = storedImageUrl('menu');
  const CATALOG_IMAGE = storedImageUrl('catalogItem');

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new MenusService(
      db as unknown as DrizzleDB,
      {
        costsOf: () => Promise.resolve(new Map()),
      } as unknown as RecipesService,
      new FakeImageStorageService(),
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(menu).values({
      id: 'menu',
      organizationId: ORG,
      name: { 'zh-TW': '菜單' },
      image: MENU_IMAGE,
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('菜單列表回傳欄位存的圖片網址', async () => {
    const [menuRow] = await service.menus(ORG);

    expect(menuRow.image).toBe(MENU_IMAGE);
  });

  it('更新菜單只收 menu 的上傳網址，原圖不變', async () => {
    for (const image of [CATALOG_IMAGE, 'data:image/png;base64,iVBORw0KGgo='])
      await expect(
        service.updateMenu({ where: { id: 'menu' }, data: { image } }),
      ).rejects.toMatchObject({ response: { code: 'imageUrlNotAllowed' } });
    expect((await service.menu({ id: 'menu' }))?.image).toBe(MENU_IMAGE);
  });
});
