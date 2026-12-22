import type { ConfigService } from '@nestjs/config';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import {
  menu,
  menuItem,
  menuItemAddOn,
  menuItemModifierGroup,
  menuSection,
  modifier,
  modifierGroup,
  offer,
} from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { withImageRefUrl, withImageUrl } from '../images/image-url.js';
import { businessDayOf } from '../inventory/offer-daily-limit.js';
import { UNDERIVABLE_LABELS } from '../inventory/recipe-labels.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import type { CreateMenuItemModifierGroupDto } from './dto/create-menu-item-modifier-group.dto.js';
import type { CreateMenuItemDto } from './dto/create-menu-item.dto.js';
import type { UpdateModifierDto } from './dto/update-modifier.dto.js';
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

describe('MenusService localized text filters and sorting', () => {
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
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } });
    await db.insert(menuSection).values([
      ...DRINKS.map((row, index) => ({
        ...row,
        menuId: 'menu',
        sortOrder: index,
        description:
          row.id === 'latte'
            ? { en: 'Espresso with milk', 'zh-TW': '義式加牛奶' }
            : null,
      })),
      {
        id: 'drinks',
        menuId: 'menu',
        name: { en: 'Drinks', 'zh-TW': '飲品' },
        sortOrder: 3,
      },
      {
        id: 'toppings',
        menuId: 'menu',
        name: { en: 'Toppings', 'zh-TW': '配料' },
        sortOrder: 4,
      },
    ]);
    await db.insert(menuItem).values(
      DRINKS.map((row, index) => ({
        ...row,
        menuId: 'menu',
        menuSectionId: 'drinks',
        sortOrder: index,
      })),
    );
    await db.insert(recipe).values([
      {
        id: 'house-latte',
        name: { en: 'House Latte', 'zh-TW': '招牌拿鐵' },
        organizationId: ORG,
        menuItemId: 'latte',
      },
      {
        id: 'black-coffee',
        name: { en: 'Black Coffee', 'zh-TW': '黑咖啡' },
        organizationId: ORG,
        menuItemId: 'americano',
      },
    ]);
    await db.insert(menuItemAddOn).values([
      {
        id: 'with-americano',
        menuItemId: 'latte',
        addOnMenuItemId: 'americano',
        sortOrder: 0,
      },
      {
        id: 'with-toppings',
        menuItemId: 'latte',
        addOnMenuSectionId: 'toppings',
        sortOrder: 1,
      },
    ]);
    await db.insert(modifierGroup).values([
      {
        id: 'ice',
        menuId: 'menu',
        displayName: { en: 'Ice level', 'zh-TW': '冰量' },
        sortOrder: 0,
      },
      {
        id: 'extras',
        menuId: 'menu',
        displayName: { en: 'Add-ons', 'zh-TW': '加料' },
        sortOrder: 1,
      },
    ]);
    await db.insert(menuItemModifierGroup).values([
      { id: 'latte-ice', menuItemId: 'latte', modifierGroupId: 'ice' },
      { id: 'latte-extras', menuItemId: 'latte', modifierGroupId: 'extras' },
    ]);
    await db.insert(modifier).values([
      {
        id: 'boba',
        modifierGroupId: 'extras',
        displayName: { en: 'Boba', 'zh-TW': '珍珠' },
        sortOrder: 0,
      },
      {
        id: 'jelly',
        modifierGroupId: 'extras',
        displayName: { en: 'Grass jelly', 'zh-TW': '仙草' },
        sortOrder: 1,
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const inEnglish = () =>
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as I18nContext);

  describe('menuSections', () => {
    const sectionIds = async (
      query: Parameters<MenusService['menuSections']>[1],
    ) =>
      (await service.menuSections('menu', query)).data
        .map(({ id }) => id)
        .filter((id) => DRINKS.some((drink) => drink.id === id));

    it.each(['zh', 'TW', 'en', '"'])(
      '快速搜尋 %s 不會因為語系鍵或 JSON 符號命中',
      async (value) => {
        expect(await sectionIds({ quickFilterValue: value })).toEqual([]);
      },
    );

    it('快速搜尋與篩選以名稱、描述的文字命中', async () => {
      expect(await sectionIds({ quickFilterValue: '拿鐵' })).toEqual(['latte']);
      expect(await sectionIds({ quickFilterValue: 'mer' })).toEqual([
        'americano',
      ]);
      expect(await sectionIds({ quickFilterValue: '牛奶' })).toEqual(['latte']);
      expect(
        await sectionIds({
          filterField: 'name',
          filterOperator: 'equals',
          filterValue: 'Latte',
        }),
      ).toEqual(['latte']);
      expect(
        await sectionIds({
          filterField: 'name',
          filterOperator: 'isAnyOf',
          filterValue: 'Americano,摩卡',
        }),
      ).toEqual(['americano', 'mocha']);
      expect(
        await sectionIds({
          filterField: 'description',
          filterOperator: 'doesNotContain',
          filterValue: 'zh',
        }),
      ).toEqual(['latte', 'americano', 'mocha']);
      expect(
        await sectionIds({
          filterField: 'description',
          filterOperator: 'isNotEmpty',
        }),
      ).toEqual(['latte']);
      expect(
        await sectionIds({
          searchField: 'name',
          searchOperator: 'startsWith',
          searchValue: 'ame',
        }),
      ).toEqual(['americano']);
    });

    it('依名稱排序時取目前語系的名稱', async () => {
      expect(
        await sectionIds({ sortBy: 'name', sortDirection: 'asc' }),
      ).toEqual(['latte', 'mocha', 'americano']);
      inEnglish();
      expect(
        await sectionIds({ sortBy: 'name', sortDirection: 'asc' }),
      ).toEqual(['americano', 'latte', 'mocha']);
    });
  });

  describe('menuSectionItems', () => {
    const itemIds = async (
      query: Parameters<MenusService['menuSectionItems']>[2],
    ) =>
      (await service.menuSectionItems('drinks', ORG, query)).data.map(
        ({ id }) => id,
      );

    it.each(['zh', 'TW', '"'])(
      '快速搜尋 %s 不會因為語系鍵或 JSON 符號命中',
      async (value) => {
        expect(await itemIds({ quickFilterValue: value })).toEqual([]);
      },
    );

    it('快速搜尋與篩選以品項與食譜名稱的文字命中', async () => {
      expect(await itemIds({ quickFilterValue: '美式' })).toEqual([
        'americano',
      ]);
      expect(await itemIds({ quickFilterValue: '招牌' })).toEqual(['latte']);
      expect(
        await itemIds({
          filterField: 'name',
          filterOperator: 'equals',
          filterValue: '摩卡',
        }),
      ).toEqual(['mocha']);
      expect(
        await itemIds({
          filterField: 'recipe',
          filterOperator: 'equals',
          filterValue: 'House Latte',
        }),
      ).toEqual(['latte']);
      expect(
        await itemIds({
          filterField: 'recipe',
          filterOperator: 'contains',
          filterValue: 'en',
        }),
      ).toEqual([]);
      expect(
        await itemIds({
          filterField: 'recipe',
          filterOperator: 'isEmpty',
        }),
      ).toEqual(['mocha']);
      expect(
        await itemIds({
          filterField: 'recipe',
          filterOperator: 'doesNotContain',
          filterValue: 'Latte',
        }),
      ).toEqual(['americano', 'mocha']);
      expect(
        await itemIds({
          searchField: 'name',
          searchOperator: 'endsWith',
          searchValue: 'tte',
        }),
      ).toEqual(['latte']);
    });

    it('依名稱排序時取目前語系的名稱', async () => {
      expect(await itemIds({ sortBy: 'name', sortDirection: 'asc' })).toEqual([
        'latte',
        'mocha',
        'americano',
      ]);
      inEnglish();
      expect(await itemIds({ sortBy: 'name', sortDirection: 'asc' })).toEqual([
        'americano',
        'latte',
        'mocha',
      ]);
    });

    it('依食譜名稱排序時取目前語系的名稱，沒有食譜的品項不論升降冪都排最後', async () => {
      expect(await itemIds({ sortBy: 'recipe', sortDirection: 'asc' })).toEqual(
        ['latte', 'americano', 'mocha'],
      );
      expect(
        await itemIds({ sortBy: 'recipe', sortDirection: 'desc' }),
      ).toEqual(['americano', 'latte', 'mocha']);
      inEnglish();
      expect(await itemIds({ sortBy: 'recipe', sortDirection: 'asc' })).toEqual(
        ['americano', 'latte', 'mocha'],
      );
      expect(
        await itemIds({ sortBy: 'recipe', sortDirection: 'desc' }),
      ).toEqual(['latte', 'americano', 'mocha']);
    });

    it('排序值相同時，依 id 排出固定順序，分頁不重複也不漏', async () => {
      const pages = [];
      for (const offset of [0, 1, 2])
        pages.push(
          ...(await itemIds({ limit: 1, offset, sortBy: 'createdAt' })),
        );
      expect(pages).toEqual(['americano', 'latte', 'mocha']);
    });

    it('同一品項的 offer 建立時間相同時，列表、單筆與價格排序都取 id 較小的那筆', async () => {
      const createdAt = new Date('2026-01-01T00:00:00Z');
      await db.insert(offer).values([
        { id: 'offer-b', menuItemId: 'mocha', price: '80', createdAt },
        { id: 'offer-a', menuItemId: 'mocha', price: '60', createdAt },
        { id: 'latte-offer', menuItemId: 'latte', price: '70', createdAt },
      ]);
      try {
        const { data } = await service.menuSectionItems('drinks', ORG, {});
        expect(data.find(({ id }) => id === 'mocha')?.offer?.id).toBe(
          'offer-a',
        );
        expect((await service.menuItem({ id: 'mocha' }, ORG))?.offer?.id).toBe(
          'offer-a',
        );
        expect(
          (await service.menuItemOffers('mocha', ORG)).map(({ id }) => id),
        ).toEqual(['offer-a', 'offer-b']);
        expect(
          await itemIds({ sortBy: 'price', sortDirection: 'asc' }),
        ).toEqual(['mocha', 'latte', 'americano']);
      } finally {
        await client.exec(`delete from offer`);
      }
    });

    it('品項帶由食譜推算的標示，食譜沒有原料或沒有食譜時為無法推算', async () => {
      await db.insert(ingredient).values({
        id: 'beef',
        organizationId: ORG,
        name: { 'zh-TW': '牛肉' },
        unitCode: 'GRM',
        containsMeat: true,
        animalOrigins: { beef: ['US', 'AU', 'US'] },
        labelsConfirmed: true,
      });
      await db.insert(recipeIngredient).values({
        id: 'latte-beef',
        recipeId: 'house-latte',
        ingredientId: 'beef',
        requiredQuantity: '10',
      });
      try {
        const { data } = await service.menuSectionItems('drinks', ORG, {});
        const labelsOf = (id: string) =>
          data.find((item) => item.id === id)?.labels;

        expect(labelsOf('latte')).toEqual({
          animalOrigins: { beef: ['AU', 'US'] },
          geneticallyModified: false,
          allergens: [],
          vegetarianCategory: null,
          derivable: true,
          complete: true,
        });
        expect(labelsOf('americano')).toEqual(UNDERIVABLE_LABELS);
        expect(labelsOf('mocha')).toEqual(UNDERIVABLE_LABELS);
      } finally {
        await client.exec(
          `delete from recipe_ingredient; delete from ingredient`,
        );
      }
    });
  });

  describe('menuItemAddOns', () => {
    const addOnIds = async (
      query: Parameters<MenusService['menuItemAddOns']>[1],
    ) =>
      (await service.menuItemAddOns('latte', query)).data.map(({ id }) => id);

    it('列表帶出加購品項與分類名稱，總數套用同樣的篩選', async () => {
      const { data, total } = await service.menuItemAddOns('latte', {
        quickFilterValue: '美式',
      });

      expect(total).toBe(1);
      expect(data).toEqual([
        expect.objectContaining({
          id: 'with-americano',
          addOnMenuItemName: expect.objectContaining({ 'zh-TW': '美式' }),
          addOnMenuSectionName: null,
          addOnMenuItemSectionId: 'drinks',
          addOnMenuItemSectionName: expect.objectContaining({
            'zh-TW': '飲品',
          }),
        }),
      ]);
    });

    it.each(['zh', 'TW', '"'])(
      '快速搜尋 %s 不會因為語系鍵或 JSON 符號命中',
      async (value) => {
        expect(await addOnIds({ quickFilterValue: value })).toEqual([]);
      },
    );

    it('分類名稱先取加購分類，沒有時取加購品項所屬分類', async () => {
      expect(await addOnIds({ quickFilterValue: '配料' })).toEqual([
        'with-toppings',
      ]);
      expect(
        await addOnIds({
          filterField: 'addOnMenuSectionName',
          filterOperator: 'equals',
          filterValue: 'Drinks',
        }),
      ).toEqual(['with-americano']);
      expect(
        await addOnIds({
          filterField: 'addOnMenuItemName',
          filterOperator: 'equals',
          filterValue: '美式',
        }),
      ).toEqual(['with-americano']);
      expect(
        await addOnIds({
          filterField: 'addOnMenuItemName',
          filterOperator: 'isEmpty',
        }),
      ).toEqual(['with-toppings']);
      expect(
        await addOnIds({
          filterField: 'addOnMenuItemName',
          filterOperator: 'doesNotContain',
          filterValue: 'Americano',
        }),
      ).toEqual(['with-toppings']);
    });

    it('依分類名稱排序時取目前語系的名稱', async () => {
      expect(
        await addOnIds({
          sortBy: 'addOnMenuSectionName',
          sortDirection: 'asc',
        }),
      ).toEqual(['with-toppings', 'with-americano']);
      inEnglish();
      expect(
        await addOnIds({
          sortBy: 'addOnMenuSectionName',
          sortDirection: 'asc',
        }),
      ).toEqual(['with-americano', 'with-toppings']);
    });
  });

  describe('modifier groups', () => {
    const groupIds = async (
      query: Parameters<MenusService['modifierGroups']>[1],
    ) => (await service.modifierGroups('menu', query)).data.map(({ id }) => id);

    const itemGroupIds = async (
      query: Parameters<MenusService['menuItemModifierGroups']>[1],
    ) =>
      (await service.menuItemModifierGroups('latte', query)).data.map(
        ({ modifierGroupId }) => modifierGroupId,
      );

    it('快速搜尋與篩選以顯示名稱的文字命中', async () => {
      expect(await groupIds({ quickFilterValue: 'zh' })).toEqual([]);
      expect(await groupIds({ quickFilterValue: '冰' })).toEqual(['ice']);
      expect(
        await groupIds({
          filterField: 'displayName',
          filterOperator: 'equals',
          filterValue: 'Add-ons',
        }),
      ).toEqual(['extras']);
      expect(await itemGroupIds({ quickFilterValue: '"' })).toEqual([]);
      expect(
        await itemGroupIds({
          filterField: 'displayName',
          filterOperator: 'equals',
          filterValue: '冰量',
        }),
      ).toEqual(['ice']);
    });

    it('依顯示名稱排序時取目前語系的名稱', async () => {
      const sorted = { sortBy: 'displayName', sortDirection: 'asc' } as const;
      expect(await groupIds(sorted)).toEqual(['ice', 'extras']);
      expect(await itemGroupIds(sorted)).toEqual(['ice', 'extras']);
      inEnglish();
      expect(await groupIds(sorted)).toEqual(['extras', 'ice']);
      expect(await itemGroupIds(sorted)).toEqual(['extras', 'ice']);
    });

    it('預設依各自的排序與 id 排列', async () => {
      expect(await groupIds({})).toEqual(['ice', 'extras']);
      expect(await itemGroupIds({})).toEqual(['extras', 'ice']);
    });

    it('欄位篩選、排序與快速搜尋使用各自的建立時間', async () => {
      const groups = await db.select().from(modifierGroup);
      const links = await db.select().from(menuItemModifierGroup);
      try {
        await db
          .update(modifierGroup)
          .set({ minSelectionCount: 1, createdAt: new Date('2020-06-01') })
          .where(eq(modifierGroup.id, 'extras'));
        await db
          .update(modifierGroup)
          .set({ createdAt: new Date('2020-07-01') })
          .where(eq(modifierGroup.id, 'ice'));
        await db
          .update(menuItemModifierGroup)
          .set({ createdAt: new Date('2021-06-01') })
          .where(eq(menuItemModifierGroup.id, 'latte-ice'));
        await db
          .update(menuItemModifierGroup)
          .set({ createdAt: new Date('2021-07-01') })
          .where(eq(menuItemModifierGroup.id, 'latte-extras'));

        const minOne = {
          filterField: 'minSelectionCount',
          filterOperator: '=',
          filterValue: '1',
        } as const;
        expect(await groupIds(minOne)).toEqual(['extras']);
        expect(await itemGroupIds(minOne)).toEqual(['extras']);

        const before2021 = {
          filterField: 'createdAt',
          filterOperator: 'before',
          filterValue: '2021-01-01',
        } as const;
        expect(await groupIds(before2021)).toEqual(['ice', 'extras']);
        expect(await itemGroupIds(before2021)).toEqual([]);

        const byCreatedAt = {
          sortBy: 'createdAt',
          sortDirection: 'asc',
        } as const;
        expect(await groupIds(byCreatedAt)).toEqual(['extras', 'ice']);
        expect(await itemGroupIds(byCreatedAt)).toEqual(['ice', 'extras']);
        expect(
          await groupIds({ sortBy: 'createdAt', sortDirection: 'desc' }),
        ).toEqual(['ice', 'extras']);

        expect(await groupIds({ quickFilterValue: '2020/' })).toEqual([
          'ice',
          'extras',
        ]);
        expect(await itemGroupIds({ quickFilterValue: '2020/' })).toEqual([]);
        expect(await groupIds({ quickFilterValue: '2021/' })).toEqual([]);
        expect(await itemGroupIds({ quickFilterValue: '2021/' })).toEqual([
          'extras',
          'ice',
        ]);
        expect(await itemGroupIds({ quickFilterValue: '冰' })).toEqual(['ice']);
      } finally {
        for (const { id, minSelectionCount, createdAt, updatedAt } of groups)
          await db
            .update(modifierGroup)
            .set({ minSelectionCount, createdAt, updatedAt })
            .where(eq(modifierGroup.id, id));
        for (const { id, createdAt, updatedAt } of links)
          await db
            .update(menuItemModifierGroup)
            .set({ createdAt, updatedAt })
            .where(eq(menuItemModifierGroup.id, id));
      }
    });

    it('同一個選項群組不能重複掛載到同一個品項，排序也不變', async () => {
      const sortOrders = () =>
        db
          .select({
            id: menuItemModifierGroup.id,
            sortOrder: menuItemModifierGroup.sortOrder,
          })
          .from(menuItemModifierGroup)
          .orderBy(menuItemModifierGroup.id);
      const before = await sortOrders();

      await expect(
        service.createMenuItemModifierGroup('latte', {
          modifierGroupId: 'extras',
        } as CreateMenuItemModifierGroupDto),
      ).rejects.toMatchObject({
        response: { code: 'modifierGroupAttached' },
        status: 409,
      });
      expect(await sortOrders()).toEqual(before);
    });
  });

  describe('modifiers', () => {
    const modifierIds = async (
      query: Parameters<MenusService['modifiers']>[2],
    ) =>
      (await service.modifiers('extras', ORG, query)).data.map(({ id }) => id);

    it('快速搜尋與篩選以顯示名稱的文字命中', async () => {
      expect(await modifierIds({ quickFilterValue: 'en' })).toEqual([]);
      expect(await modifierIds({ quickFilterValue: '珍珠' })).toEqual(['boba']);
      expect(
        await modifierIds({
          filterField: 'displayName',
          filterOperator: 'equals',
          filterValue: 'Grass jelly',
        }),
      ).toEqual(['jelly']);
    });

    it('依顯示名稱排序時取目前語系的名稱', async () => {
      const sorted = { sortBy: 'displayName', sortDirection: 'asc' } as const;
      expect(await modifierIds(sorted)).toEqual(['jelly', 'boba']);
      inEnglish();
      expect(await modifierIds(sorted)).toEqual(['boba', 'jelly']);
    });

    it('取得單一選項時帶門市幣別，不存在時回帶代碼的 404', async () => {
      await expect(
        service.modifier({ id: 'boba' }, ORG),
      ).resolves.toMatchObject({
        id: 'boba',
        modifierGroupId: 'extras',
        priceCurrency: 'TWD',
      });
      await expect(
        service.modifier({ id: 'missing' }, ORG),
      ).rejects.toMatchObject({
        response: { code: 'modifierNotFound' },
        status: 404,
      });
    });
  });

  describe('missing records', () => {
    const inTranslation = () =>
      vi.spyOn(I18nContext, 'current').mockReturnValue({
        t: (key: string) => `translated:${key}`,
      } as unknown as I18nContext);

    it('品項不存在時回 404，帶代碼與翻譯後的訊息', async () => {
      inTranslation();

      await expect(
        service.createMenuItemModifierGroup('missing', {
          modifierGroupId: 'extras',
        } as CreateMenuItemModifierGroupDto),
      ).rejects.toMatchObject({
        response: {
          code: 'menuItemNotFound',
          message: 'translated:common.menus.menuItemNotFound',
        },
        status: 404,
      });
    });

    it('選項群組不在品項的菜單時回 404，帶代碼與翻譯後的訊息', async () => {
      inTranslation();

      await expect(
        service.createMenuItemModifierGroup('latte', {
          modifierGroupId: 'missing',
        } as CreateMenuItemModifierGroupDto),
      ).rejects.toMatchObject({
        response: {
          code: 'modifierGroupNotFound',
          message: 'translated:common.menus.modifierGroupNotFound',
        },
        status: 404,
      });
    });

    it.each([
      { id: 'missing', menuItemId: 'latte' },
      { id: 'with-americano', menuItemId: 'americano' },
    ])('加購不存在或不屬於該品項時，更新與刪除都回 404：%j', async (where) => {
      const notFound = {
        response: { code: 'addOnNotFound' },
        status: 404,
      };
      await expect(
        service.updateMenuItemAddOn(where, { addOnMenuItemId: 'americano' }),
      ).rejects.toMatchObject(notFound);
      await expect(service.deleteMenuItemAddOn(where)).rejects.toMatchObject(
        notFound,
      );
    });

    it.each([
      {
        code: 'menuNotFound',
        run: () => service.updateMenu({ where: { id: 'missing' }, data: {} }),
      },
      {
        code: 'menuSectionNotFound',
        run: () => service.deleteMenuSection({ id: 'missing' }),
      },
      {
        code: 'menuItemNotFound',
        run: () => service.deleteMenuItem({ id: 'missing' }),
      },
      {
        code: 'modifierGroupNotFound',
        run: () =>
          service.updateModifierGroup({ where: { id: 'missing' }, data: {} }),
      },
      {
        code: 'modifierGroupNotFound',
        run: () =>
          service.updateModifierGroup({
            where: { id: 'missing' },
            data: { minSelectionCount: 1 },
          }),
      },
      {
        code: 'modifierGroupNotFound',
        run: () => service.deleteModifierGroup({ id: 'missing' }),
      },
    ])('單筆更新或刪除的列已不存在時回 404：$code', async ({ code, run }) => {
      await expect(run()).rejects.toMatchObject({
        response: { code },
        status: 404,
      });
    });
  });
  it.each([
    { id: 'missing', menuItemId: 'latte' },
    { id: 'latte-ice', menuItemId: 'americano' },
  ])(
    '掛載的選項群組不存在或不屬於該品項時，單筆與批次移除都回 404：%j',
    async ({ id, menuItemId }) => {
      const notFound = {
        response: { code: 'menuItemModifierGroupNotFound' },
        status: 404,
      };
      await expect(
        service.deleteMenuItemModifierGroup({ id, menuItemId }),
      ).rejects.toMatchObject(notFound);
      await expect(
        service.deleteMenuItemModifierGroups(menuItemId, [id]),
      ).rejects.toMatchObject(notFound);
    },
  );
  describe('優惠價期間', () => {
    const endsBeforeStart = {
      price: '80',
      validFrom: '2025-06-02',
      validThrough: '2025-06-01',
    };

    it('新增與更新時結束日早於開始日回 400', async () => {
      const rejected = {
        response: { code: 'promoDateRangeInvalid' },
        status: 400,
      };
      await expect(
        service.createOffer('latte', ORG, {
          price: '100',
          priceSpecification: endsBeforeStart,
        }),
      ).rejects.toMatchObject(rejected);
      await expect(
        service.updateOffer({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { priceSpecification: endsBeforeStart },
        }),
      ).rejects.toMatchObject(rejected);
    });

    it('品項的新增與更新帶的優惠價結束日早於開始日時回 400', async () => {
      const rejected = {
        response: { code: 'promoDateRangeInvalid' },
        status: 400,
      };
      const offerData = { price: '100', priceSpecification: endsBeforeStart };
      await expect(
        service.createMenuItem('missing', ORG, {
          name: { 'zh-TW': '新品' },
          offer: offerData,
        } as CreateMenuItemDto),
      ).rejects.toMatchObject(rejected);
      await expect(
        service.updateMenuItem({
          where: { id: 'latte' },
          organizationId: ORG,
          data: { offer: offerData },
        }),
      ).rejects.toMatchObject(rejected);
    });

    it('同一天開始與結束可以存', async () => {
      await expect(
        service.createOffer('latte', ORG, {
          price: '100',
          priceSpecification: {
            price: '80',
            validFrom: '2025-06-01',
            validThrough: '2025-06-01',
          },
        }),
      ).resolves.toMatchObject({ menuItemId: 'latte' });
    });

    it('品項已有定價時回 409，不再新增一筆不會生效的定價', async () => {
      await db
        .insert(offer)
        .values({ id: 'mocha-offer', menuItemId: 'mocha', price: '80' });
      try {
        await expect(
          service.createOffer('mocha', ORG, { price: '120' }),
        ).rejects.toMatchObject({
          response: { code: 'offerExists' },
          status: 409,
        });
        expect(
          await db.select().from(offer).where(eq(offer.menuItemId, 'mocha')),
        ).toHaveLength(1);
      } finally {
        await db.delete(offer).where(eq(offer.menuItemId, 'mocha'));
      }
    });
  });

  describe('加購對象', () => {
    const rejected = {
      response: { code: 'addOnTargetRequired' },
      status: 400,
    };

    it.each([
      {},
      { addOnMenuItemId: null, addOnMenuSectionId: null },
      { addOnMenuItemId: 'americano', addOnMenuSectionId: 'toppings' },
    ])('建立時要剛好指定一個品項或分類：%j', async (data) => {
      await expect(
        service.createMenuItemAddOn('latte', data as never),
      ).rejects.toMatchObject(rejected);
    });

    it.each([
      { addOnMenuItemId: 'americano' },
      { addOnMenuSectionId: 'toppings' },
    ])(
      '同一個加購品項或分類不能重複加到同一個品項，排序也不變：%j',
      async (data) => {
        const sortOrders = () =>
          db
            .select({
              id: menuItemAddOn.id,
              sortOrder: menuItemAddOn.sortOrder,
            })
            .from(menuItemAddOn)
            .orderBy(menuItemAddOn.id);
        const before = await sortOrders();

        await expect(
          service.createMenuItemAddOn('latte', data),
        ).rejects.toMatchObject({
          response: { code: 'addOnTargetAttached' },
          status: 409,
        });
        expect(await sortOrders()).toEqual(before);
      },
    );

    it('更新成品項已有的加購對象會擋下', async () => {
      await expect(
        service.updateMenuItemAddOn(
          { id: 'with-toppings', menuItemId: 'latte' },
          { addOnMenuItemId: 'americano', addOnMenuSectionId: null },
        ),
      ).rejects.toMatchObject({
        response: { code: 'addOnTargetAttached' },
        status: 409,
      });
    });

    it('更新時把唯一的對象清掉會擋下，另指定一個品項才通過', async () => {
      const where = { id: 'with-toppings', menuItemId: 'latte' };

      await expect(
        service.updateMenuItemAddOn(where, { addOnMenuSectionId: null }),
      ).rejects.toMatchObject(rejected);
      await expect(
        service.updateMenuItemAddOn(where, { addOnMenuItemId: 'mocha' }),
      ).rejects.toMatchObject(rejected);
      await expect(
        service.updateMenuItemAddOn(where, {
          addOnMenuItemId: 'mocha',
          addOnMenuSectionId: null,
        }),
      ).resolves.toMatchObject({
        addOnMenuItemId: 'mocha',
        addOnMenuSectionId: null,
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
      service.updateModifierAvailability({
        where: { id: 'jelly' },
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
        service.updateModifierAvailability({
          where: { id: 'jelly' },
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
        service.updateModifierAvailability({
          where: { id: 'jelly' },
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
        service.updateModifier({
          where: { id: 'jelly' },
          organizationId: ORG,
          data: { dailyLimit: null, inventoryLevel: null },
        }),
      ).resolves.toMatchObject({
        dailyLimit: null,
        dailyLimitResetOn: null,
        inventoryLevel: null,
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
      await expect(
        service.updateMenuItem({
          where: { id: 'americano' },
          organizationId: ORG,
          data: { offer: { price: '60', inventoryLevel: { value: 3 } } },
        }),
      ).resolves.toMatchObject({
        offer: { inventoryLevel: { unitText: '份', value: 3 } },
      });
      await expect(update({ value: null })).resolves.toMatchObject({
        inventoryLevel: { unitText: '份' },
      });
      await expect(update({ unitText: null })).resolves.toMatchObject({
        inventoryLevel: null,
      });

      await db
        .update(modifier)
        .set({ dailyLimit: null, inventoryLevel: { unitText: '份', value: 4 } })
        .where(eq(modifier.id, 'jelly'));
      await expect(
        service.updateModifier({
          where: { id: 'jelly' },
          organizationId: ORG,
          data: { inventoryLevel: { unitText: '杯' } },
        }),
      ).resolves.toMatchObject({
        inventoryLevel: { unitText: '杯', value: 4 },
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

    it('編輯品項時一併設定 offer 的限購，既有 offer 與新建 offer 都驗證', async () => {
      await db.insert(menuItem).values({
        id: 'cold-brew',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '冷萃' },
      });
      const updateItem = (id: string, dailyLimit: number, maxValue: number) =>
        service.updateMenuItem({
          where: { id },
          organizationId: ORG,
          data: {
            offer: { price: '60', dailyLimit, eligibleQuantity: { maxValue } },
          },
        });
      const rejected = {
        response: { code: 'eligibleQuantityExceedsDailyLimit' },
      };

      for (const id of ['americano', 'cold-brew']) {
        await expect(updateItem(id, 5, 6)).rejects.toMatchObject(rejected);
        await expect(updateItem(id, 5, 2)).resolves.toMatchObject({
          offer: { dailyLimit: 5, eligibleQuantity: { maxValue: 2 } },
        });
      }

      await db.delete(menuItem).where(eq(menuItem.id, 'cold-brew'));
      await db
        .update(offer)
        .set({ dailyLimit: null, eligibleQuantity: null })
        .where(eq(offer.id, 'americano-offer'));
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
      const update = (data: UpdateModifierDto) =>
        service.updateModifier({
          where: { id: 'jelly' },
          organizationId: ORG,
          data,
        });
      const updateAvailability = (maxValue: number, canUpdateMenu: boolean) =>
        service.updateModifierAvailability({
          where: { id: 'jelly' },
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
        service.updateModifierAvailability({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: false,
        }),
      ).rejects.toMatchObject({ response: { code: 'modifierNotFound' } });
      await expect(
        service.updateOfferAvailability({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: true,
        }),
      ).rejects.toMatchObject({ response: { code: 'offerNotFound' } });
      await expect(
        service.updateModifierAvailability({
          where: { id: 'missing' },
          organizationId: ORG,
          data: { availability: 'SoldOut' },
          canUpdateMenu: true,
        }),
      ).rejects.toMatchObject({ response: { code: 'modifierNotFound' } });
    });
  });
});

describe('MenusService 列表的圖片網址', () => {
  let client: PGlite;
  let service: MenusService;
  let imageStorage: ImageStorageService;
  const MENU_IMAGE = 'data:image/png;base64,iVBORw0KGgo=';
  const SECTION_IMAGE = 'data:image/jpeg;base64,/9j/4AAQ';
  const ITEM_IMAGE = 'data:image/webp;base64,UklGRg==';
  const MODIFIER_IMAGE = 'data:image/png;base64,Qm9iYQ==';

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    imageStorage = new ImageStorageService({
      get: () => undefined,
    } as unknown as ConfigService);
    service = new MenusService(
      db as unknown as DrizzleDB,
      {
        costsOf: () => Promise.resolve(new Map()),
      } as unknown as RecipesService,
      imageStorage,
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
    await db.insert(menuSection).values({
      id: 'drinks',
      menuId: 'menu',
      name: { 'zh-TW': '飲品' },
      image: SECTION_IMAGE,
    });
    await db.insert(menuItem).values([
      {
        id: 'latte',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '拿鐵' },
        image: ITEM_IMAGE,
        sortOrder: 0,
      },
      {
        id: 'mocha',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '摩卡' },
        sortOrder: 1,
      },
    ]);
    await db.insert(modifierGroup).values({
      id: 'extras',
      menuId: 'menu',
      displayName: { 'zh-TW': '加料' },
    });
    await db.insert(modifier).values({
      id: 'boba',
      modifierGroupId: 'extras',
      displayName: { 'zh-TW': '珍珠' },
      image: MODIFIER_IMAGE,
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('選項列表不載入圖片，網址和 withImageUrl 相同', async () => {
    const { data } = await service.modifiers('extras', ORG);

    expect(data[0]).not.toHaveProperty('image');
    expect(withImageRefUrl('modifier', data[0]).imageUrl).toBe(
      withImageUrl('modifier', { id: 'boba', image: MODIFIER_IMAGE }).imageUrl,
    );
  });

  it('新增與更新選項的圖片經過 modifier 的圖片儲存，沒送圖片時保留原圖', async () => {
    const store = vi.spyOn(imageStorage, 'store');

    const created = await service.createModifier('extras', ORG, {
      displayName: { 'zh-TW': '椰果' },
      image: ITEM_IMAGE,
    });
    expect(store).toHaveBeenCalledWith('modifier', ITEM_IMAGE);
    expect(created.image).toBe(ITEM_IMAGE);

    const renamed = await service.updateModifier({
      where: { id: created.id },
      organizationId: ORG,
      data: { displayName: { 'zh-TW': '大椰果' } },
    });
    expect(store).toHaveBeenLastCalledWith('modifier', undefined);
    expect(renamed.image).toBe(ITEM_IMAGE);

    const cleared = await service.updateModifier({
      where: { id: created.id },
      organizationId: ORG,
      data: { image: null },
    });
    expect(store).toHaveBeenLastCalledWith('modifier', null);
    expect(cleared.image).toBeNull();
  });

  it('菜單、分類與品項列表不載入圖片，網址和 withImageUrl 相同', async () => {
    const [menuRow] = await service.menus(ORG);
    const { data: sections } = await service.menuSections('menu');
    const { data: items } = await service.menuSectionItems('drinks', ORG);

    expect(menuRow).not.toHaveProperty('image');
    expect(withImageRefUrl('menu', menuRow).imageUrl).toBe(
      withImageUrl('menu', { id: 'menu', image: MENU_IMAGE }).imageUrl,
    );
    expect(withImageRefUrl('menuSection', sections[0]).imageUrl).toBe(
      withImageUrl('menuSection', { id: 'drinks', image: SECTION_IMAGE })
        .imageUrl,
    );
    expect(
      items.map((item) => withImageRefUrl('menuItem', item).imageUrl),
    ).toEqual([
      withImageUrl('menuItem', { id: 'latte', image: ITEM_IMAGE }).imageUrl,
      null,
    ]);
  });
});
