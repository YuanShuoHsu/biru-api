import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { eq, inArray } from 'drizzle-orm';
import { seedStoreMenu } from '../../test/store-menu.js';
import { storedImageUrl } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import { OWN_CUP_DISCOUNT } from '../common/constants/own-cup.js';
import {
  catalogItem,
  catalogItemExcludedModifier,
  catalogModifier,
  catalogModifierGroup,
  catalogMedia,
  catalogModifierRule,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { menu, menuSection, offer } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import { UNDERIVABLE_LABELS } from '../inventory/recipe-labels.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { MenuItemSalesService } from '../orders/menu-item-sales.service.js';

import { PublicMenusService } from './menus-public.service.js';

const ORG = 'org';

const resetDailyLimits = vi.fn(() => Promise.resolve(0));

const MENU_IMAGE = storedImageUrl('menu', 'menu');
const SECTION_IMAGE = storedImageUrl('catalogSection', 'section');
const LATTE_IMAGE = storedImageUrl('catalogItem', 'latte');
const OOLONG_IMAGE = 'data:image/bmp;base64,Qk0=';
const BOBA_IMAGE = storedImageUrl('catalogModifier', 'boba');

describe('PublicMenusService.findOrderMenu', () => {
  let client: PGlite;
  let service: PublicMenusService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, {
      schema,
    });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PublicMenusService(
      db as unknown as DrizzleDB,
      {
        getSalesByMenuItemId: () => Promise.resolve(new Map()),
      } as unknown as MenuItemSalesService,
      { resetDailyLimits } as unknown as MenuStockService,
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
    await seedStoreMenu(db as unknown as DrizzleDB, {
      sections: [
        {
          id: 'drinks',
          menuId: 'menu',
          name: { 'zh-TW': '飲品' },
          image: SECTION_IMAGE,
          sortOrder: 1,
        },
        {
          id: 'tea',
          menuId: 'menu',
          parentCatalogSectionId: 'drinks',
          name: { 'zh-TW': '茶' },
          sortOrder: 0,
        },
      ],
      items: [
        {
          id: 'latte',
          menuId: 'menu',
          catalogSectionId: 'drinks',
          name: { 'zh-TW': '拿鐵' },
          image: LATTE_IMAGE,
        },
        {
          id: 'oolong',
          menuId: 'menu',
          catalogSectionId: 'tea',
          name: { 'zh-TW': '烏龍茶' },
          image: OOLONG_IMAGE,
        },
      ],
      modifierGroups: [{ id: 'extras', displayName: { 'zh-TW': '加料' } }],
      modifiers: [
        {
          id: 'boba',
          menuId: 'menu',
          catalogModifierGroupId: 'extras',
          displayName: { 'zh-TW': '珍珠' },
          image: BOBA_IMAGE,
          sortOrder: 0,
        },
        {
          id: 'jelly',
          menuId: 'menu',
          catalogModifierGroupId: 'extras',
          displayName: { 'zh-TW': '仙草' },
          sortOrder: 1,
        },
      ],
      itemModifierGroups: [
        {
          id: 'latte-extras',
          catalogItemId: 'latte',
          catalogModifierGroupId: 'extras',
        },
      ],
      addOns: [
        {
          id: 'latte-tea',
          catalogItemId: 'latte',
          addOnCatalogItemId: 'oolong',
        },
        {
          id: 'oolong-latte',
          catalogItemId: 'oolong',
          addOnCatalogItemId: 'latte',
        },
        {
          id: 'oolong-drinks',
          catalogItemId: 'oolong',
          addOnCatalogSectionId: 'drinks',
          sortOrder: 1,
        },
      ],
    });
  });

  afterAll(async () => {
    await client.close();
  });

  it('讀菜單前先補做這間門市的每日限量恢復', async () => {
    resetDailyLimits.mockClear();

    await service.findOrderMenu(ORG, 'zh-TW');

    expect(resetDailyLimits).toHaveBeenCalledWith(ORG);
  });

  it('讀取期間到達的同語言請求合併成下一次讀取，並看得到讀取開始後的變更', async () => {
    const db = drizzle(client, { schema });
    const nameOf = (menu: Awaited<ReturnType<typeof service.findOrderMenu>>) =>
      menu?.sections.find(({ id }) => id === 'tea')?.menuItems[0].name;
    resetDailyLimits.mockClear();

    const first = service.findOrderMenu(ORG, 'zh-TW');
    const name = nameOf(await service.findOrderMenu(ORG, 'zh-TW'));
    await first;
    expect(resetDailyLimits).toHaveBeenCalledTimes(2);
    resetDailyLimits.mockClear();

    let release = () => {};
    resetDailyLimits.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(0);
        }),
    );
    const running = service.findOrderMenu(ORG, 'zh-TW');
    const otherLanguage = service.findOrderMenu(ORG, 'en');
    const waiting = Array.from({ length: 5 }, () =>
      service.findOrderMenu(ORG, 'zh-TW'),
    );
    release();
    await running;
    await db
      .update(catalogItem)
      .set({ name: { 'zh-TW': '新烏龍' } })
      .where(eq(catalogItem.id, 'oolong'));

    try {
      const late = service.findOrderMenu(ORG, 'zh-TW');
      const menus = await Promise.all(waiting);
      await otherLanguage;

      expect(new Set(menus).size).toBe(1);
      expect(nameOf(await late)).toBe('新烏龍');
      expect(resetDailyLimits).toHaveBeenCalledTimes(4);
    } finally {
      await db
        .update(catalogItem)
        .set({ name: { 'zh-TW': name! } })
        .where(eq(catalogItem.id, 'oolong'));
    }
  });

  it('讀取失敗時，等待中的請求與之後的請求仍會重新讀取', async () => {
    resetDailyLimits.mockRejectedValueOnce(new Error('db down'));

    const failed = service.findOrderMenu(ORG, 'zh-TW');
    const waiting = service.findOrderMenu(ORG, 'zh-TW');

    await expect(failed).rejects.toThrow('db down');
    await expect(waiting).resolves.toMatchObject({ id: 'menu' });

    resetDailyLimits.mockRejectedValueOnce(new Error('db down'));
    await expect(service.findOrderMenu(ORG, 'zh-TW')).rejects.toThrow(
      'db down',
    );
    await expect(service.findOrderMenu(ORG, 'zh-TW')).resolves.toMatchObject({
      id: 'menu',
    });
  });

  it('門市沒有自己寫用餐須知時，顯示品牌的標題與內容', async () => {
    await expect(service.findOrderMenu(ORG, 'zh-TW')).resolves.toMatchObject({
      name: '用餐須知',
      description: expect.stringContaining('室內全面禁菸') as string,
      imageUrl: MENU_IMAGE,
    });
  });

  it('lists sub-sections with their items in the menu-wide section order', async () => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');

    expect(
      orderMenu?.sections.map(({ id, menuItems }) => [
        id,
        menuItems.map((item) => item.id),
      ]),
    ).toEqual([
      ['tea', ['oolong']],
      ['drinks', ['latte']],
    ]);
  });

  it('品項帶出目錄品項 id，前台才能對應預購券', async () => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');

    expect(
      orderMenu?.sections.flatMap(({ menuItems }) =>
        menuItems.map(({ catalogItemId, id }) => [id, catalogItemId]),
      ),
    ).toEqual([
      ['oolong', 'oolong'],
      ['latte', 'latte'],
    ]);
  });

  it('returns the stored image urls as they are', async () => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
    const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
    const latte = sections.get('drinks')?.menuItems[0];
    const oolong = sections.get('tea')?.menuItems[0];

    expect(orderMenu?.imageUrl).toBe(MENU_IMAGE);
    expect(sections.get('drinks')?.imageUrl).toBe(SECTION_IMAGE);
    expect(latte?.imageUrl).toBe(LATTE_IMAGE);
    expect(oolong?.imageUrl).toBe(OOLONG_IMAGE);
    expect(sections.get('tea')?.imageUrl).toBeNull();
    expect(oolong?.addOns[0].menuItems[0].imageUrl).toBe(latte?.imageUrl);
    expect(oolong?.addOns[1].menuItems.map(({ imageUrl }) => imageUrl)).toEqual(
      [latte?.imageUrl],
    );
    expect(latte?.addOns[0].menuItems[0].imageUrl).toBe(OOLONG_IMAGE);
    expect(latte).not.toHaveProperty('image');
  });

  it('returns modifier image urls instead of the image, also under add-on items', async () => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
    const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
    const [boba, jelly] =
      sections.get('drinks')?.menuItems[0].modifierGroups[0].modifiers ?? [];

    expect(boba.imageUrl).toBe(BOBA_IMAGE);
    expect(jelly.imageUrl).toBeNull();
    expect(boba).not.toHaveProperty('image');
    expect(
      sections.get('tea')?.menuItems[0].addOns[0].menuItems[0].modifierGroups[0]
        .modifiers[0].imageUrl,
    ).toBe(boba.imageUrl);
  });

  it('品項、加購品項與選項依排列順序回傳封面之後的圖片與影片，沒有的為空陣列', async () => {
    const db = drizzle(client, { schema });
    await db.insert(catalogMedia).values([
      { id: 'side', catalogItemId: 'latte', image: 'side.webp', sortOrder: 1 },
      { id: 'top', catalogItemId: 'latte', image: 'top.webp', sortOrder: 0 },
      {
        id: 'close',
        catalogModifierId: 'boba',
        type: 'video',
        image: 'close.webp',
        url: 'close.mp4',
      },
    ]);

    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
      const latte = sections.get('drinks')?.menuItems[0];
      const oolong = sections.get('tea')?.menuItems[0];
      const latteMedia = [
        { id: 'top', type: 'image', imageUrl: 'top.webp', url: null },
        { id: 'side', type: 'image', imageUrl: 'side.webp', url: null },
      ];

      expect(latte?.media).toEqual(latteMedia);
      expect(oolong?.media).toEqual([]);
      expect(oolong?.addOns[0].menuItems[0].media).toEqual(latteMedia);
      expect(
        latte?.modifierGroups[0].modifiers.map(({ media }) => media),
      ).toEqual([
        [
          {
            id: 'close',
            type: 'video',
            imageUrl: 'close.webp',
            url: 'close.mp4',
          },
        ],
        [],
      ]);
    } finally {
      await db.delete(catalogMedia);
    }
  });

  it('品項、加購品項與選項回傳由各自食譜推算的標示，沒有食譜的為無法推算', async () => {
    const db = drizzle(client, { schema });
    await db.insert(ingredient).values([
      {
        id: 'milk',
        organizationId: ORG,
        name: { 'zh-TW': '鮮奶' },
        unitCode: 'MLT',
        containsMilk: true,
        allergens: ['Milk'],
        labelsConfirmed: true,
      },
      {
        id: 'tapioca',
        organizationId: ORG,
        name: { 'zh-TW': '粉圓' },
        unitCode: 'GRM',
      },
    ]);
    await db.insert(recipe).values([
      {
        id: 'latte-recipe',
        organizationId: ORG,
        menuItemId: 'latte',
        name: { 'zh-TW': '拿鐵' },
      },
      {
        id: 'boba-recipe',
        organizationId: ORG,
        modifierId: 'boba',
        name: { 'zh-TW': '珍珠' },
      },
    ]);
    await db.insert(recipeIngredient).values([
      {
        id: 'latte-milk',
        recipeId: 'latte-recipe',
        ingredientId: 'milk',
        requiredQuantity: '200',
      },
      {
        id: 'boba-tapioca',
        recipeId: 'boba-recipe',
        ingredientId: 'tapioca',
        requiredQuantity: '50',
      },
    ]);
    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
      const latte = sections.get('drinks')?.menuItems[0];
      const oolong = sections.get('tea')?.menuItems[0];
      const [boba, jelly] = latte?.modifierGroups[0].modifiers ?? [];
      const latteLabels = {
        animalOrigins: {},
        geneticallyModified: false,
        allergens: ['Milk'],
        vegetarianCategory: 'Lacto',
        derivable: true,
        complete: true,
      };

      expect(latte?.labels).toEqual(latteLabels);
      expect(oolong?.labels).toEqual(UNDERIVABLE_LABELS);
      expect(oolong?.addOns[0].menuItems[0].labels).toEqual(latteLabels);
      expect(boba.labels).toMatchObject({
        vegetarianCategory: null,
        derivable: true,
        complete: false,
      });
      expect(jelly.labels).toEqual(UNDERIVABLE_LABELS);
      expect(
        oolong?.addOns[0].menuItems[0].modifierGroups[0].modifiers[0].labels,
      ).toEqual(boba.labels);
    } finally {
      await db.delete(recipe);
      await db.delete(ingredient);
    }
  });

  it('原料標示沒填完的品項不回傳素食、無麩質等由成分決定的飲食類型', async () => {
    const db = drizzle(client, { schema });
    const dietsOf = async () => {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      return orderMenu?.sections.find(({ id }) => id === 'drinks')?.menuItems[0]
        .suitableForDiet;
    };
    await db
      .update(catalogItem)
      .set({
        suitableForDiet: ['GlutenFreeDiet', 'LowFatDiet', 'VegetarianDiet'],
      })
      .where(eq(catalogItem.id, 'latte'));
    await db.insert(ingredient).values({
      id: 'milk',
      organizationId: ORG,
      name: { 'zh-TW': '鮮奶' },
      unitCode: 'GRM',
    });
    await db.insert(recipe).values({
      id: 'latte-recipe',
      organizationId: ORG,
      menuItemId: 'latte',
      name: { 'zh-TW': '拿鐵' },
    });
    await db.insert(recipeIngredient).values({
      id: 'latte-milk',
      recipeId: 'latte-recipe',
      ingredientId: 'milk',
      requiredQuantity: '200',
    });

    try {
      expect(await dietsOf()).toEqual(['LowFatDiet']);

      await db
        .update(ingredient)
        .set({ containsMilk: true, labelsConfirmed: true })
        .where(eq(ingredient.id, 'milk'));

      expect(await dietsOf()).toEqual([
        'GlutenFreeDiet',
        'LowFatDiet',
        'VegetarianDiet',
      ]);
    } finally {
      await db.delete(recipe);
      await db.delete(ingredient);
      await db
        .update(catalogItem)
        .set({ suitableForDiet: null })
        .where(eq(catalogItem.id, 'latte'));
    }
  });

  it('選項回傳品牌目錄設定的可選溫度，沒設定的為 null，加購品項底下也是', async () => {
    const db = drizzle(client, { schema });
    await db
      .update(catalogModifier)
      .set({ servingTemperatures: ['Iced'] })
      .where(eq(catalogModifier.id, 'boba'));

    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
      const modifiersOf = (
        groups: { modifiers: { id: string; servingTemperatures: unknown }[] }[],
      ) =>
        groups[0].modifiers.map(({ id, servingTemperatures }) => [
          id,
          servingTemperatures,
        ]);

      expect(
        modifiersOf(sections.get('drinks')?.menuItems[0].modifierGroups ?? []),
      ).toEqual([
        ['boba', ['Iced']],
        ['jelly', null],
      ]);
      expect(
        modifiersOf(
          sections.get('tea')?.menuItems[0].addOns[0].menuItems[0]
            .modifierGroups ?? [],
        ),
      ).toEqual([
        ['boba', ['Iced']],
        ['jelly', null],
      ]);
    } finally {
      await db
        .update(catalogModifier)
        .set({ servingTemperatures: null })
        .where(eq(catalogModifier.id, 'boba'));
    }
  });

  it('自備杯選項回傳每杯折的金額，其他選項為 null，加購品項底下也是', async () => {
    const db = drizzle(client, { schema });
    await db
      .update(catalogModifier)
      .set({ customerProvidedCup: true })
      .where(eq(catalogModifier.id, 'boba'));

    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));

      for (const groups of [
        sections.get('drinks')?.menuItems[0].modifierGroups,
        sections.get('tea')?.menuItems[0].addOns[0].menuItems[0].modifierGroups,
      ])
        expect(
          groups?.[0].modifiers.map(({ id, ownCupDiscount }) => [
            id,
            ownCupDiscount,
          ]),
        ).toEqual([
          ['boba', OWN_CUP_DISCOUNT],
          ['jelly', null],
        ]);
    } finally {
      await db
        .update(catalogModifier)
        .set({ customerProvidedCup: false })
        .where(eq(catalogModifier.id, 'boba'));
    }
  });

  it('品項與加購品項回傳推薦與固定辣度，選項回傳辣度', async () => {
    const db = drizzle(client, { schema });
    await db
      .update(catalogModifier)
      .set({ spiceLevel: 'MediumSpicy' })
      .where(eq(catalogModifier.id, 'boba'));
    await db
      .update(catalogItem)
      .set({ recommendedSpiceLevel: 'MediumSpicy' })
      .where(eq(catalogItem.id, 'latte'));
    await db
      .update(catalogItem)
      .set({ fixedSpiceLevel: 'ExtraSpicy' })
      .where(eq(catalogItem.id, 'oolong'));

    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
      const latte = sections.get('drinks')?.menuItems[0];
      const oolong = sections.get('tea')?.menuItems[0];
      const addOnLatte = oolong?.addOns[0].menuItems[0];

      expect([latte?.recommendedSpiceLevel, latte?.fixedSpiceLevel]).toEqual([
        'MediumSpicy',
        null,
      ]);
      expect([oolong?.recommendedSpiceLevel, oolong?.fixedSpiceLevel]).toEqual([
        null,
        'ExtraSpicy',
      ]);
      expect(addOnLatte?.recommendedSpiceLevel).toBe('MediumSpicy');
      for (const groups of [latte?.modifierGroups, addOnLatte?.modifierGroups])
        expect(
          groups?.[0].modifiers.map(({ id, spiceLevel }) => [id, spiceLevel]),
        ).toEqual([
          ['boba', 'MediumSpicy'],
          ['jelly', null],
        ]);
    } finally {
      await db
        .update(catalogModifier)
        .set({ spiceLevel: null })
        .where(eq(catalogModifier.id, 'boba'));
      await db
        .update(catalogItem)
        .set({ recommendedSpiceLevel: null, fixedSpiceLevel: null })
        .where(inArray(catalogItem.id, ['latte', 'oolong']));
    }
  });

  it('品項與加購品項回傳各杯型的最高值、咖啡因等級與原料產地', async () => {
    const db = drizzle(client, { schema });
    const regular = {
      cupSize: '12oz' as const,
      caffeineMaxMg: 150,
      sugarMaxG: 39,
      caloriesMaxKcal: 298,
    };
    const large = {
      cupSize: '16oz' as const,
      caffeineMaxMg: 234,
      sugarMaxG: 53,
      caloriesMaxKcal: null,
    };
    const ingredientOrigins = { coffee: ['CO', 'BR'] };
    await db
      .update(catalogItem)
      .set({ drinkFacts: [large, regular], ingredientOrigins })
      .where(eq(catalogItem.id, 'latte'));

    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
      const latte = sections.get('drinks')?.menuItems[0];
      const oolong = sections.get('tea')?.menuItems[0];

      for (const item of [latte, oolong?.addOns[0].menuItems[0]])
        expect(item).toMatchObject({
          drinkFacts: [
            { ...regular, caffeineLevel: 'Yellow' },
            { ...large, caffeineLevel: 'Red' },
          ],
          caffeineLevel: 'Red',
          ingredientOrigins,
        });
      expect(oolong).toMatchObject({
        drinkFacts: [],
        caffeineLevel: null,
        ingredientOrigins: null,
      });
    } finally {
      await db
        .update(catalogItem)
        .set({ drinkFacts: [], ingredientOrigins: null })
        .where(eq(catalogItem.id, 'latte'));
    }
  });

  it('品項與加購品項回傳在這個品項停用的選項 id，沒有停用的為空陣列', async () => {
    const db = drizzle(client, { schema });
    await db.insert(catalogItemExcludedModifier).values({
      id: 'latte-no-boba',
      catalogItemId: 'latte',
      catalogModifierId: 'boba',
    });

    try {
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
      const latte = sections.get('drinks')?.menuItems[0];
      const oolong = sections.get('tea')?.menuItems[0];

      expect(latte?.excludedModifierIds).toEqual(['boba']);
      expect(oolong?.excludedModifierIds).toEqual([]);
      expect(oolong?.addOns[0].menuItems[0].excludedModifierIds).toEqual([
        'boba',
      ]);
      expect(latte?.addOns[0].menuItems[0].excludedModifierIds).toEqual([]);
    } finally {
      await db.delete(catalogItemExcludedModifier);
    }
  });

  it('選項回傳這個品項上需要與排除的選項 id，排除含反向條件；需要的選項都不在品項上或被品項停用時標記，不在菜單上的選項的規則不影響，加購品項底下也是', async () => {
    const db = drizzle(client, { schema });
    await db.insert(catalogModifierGroup).values({
      id: 'unlisted',
      displayName: { 'zh-TW': '其他' },
    });
    await db.insert(catalogModifier).values([
      {
        id: 'pudding',
        catalogModifierGroupId: 'extras',
        displayName: { 'zh-TW': '布丁' },
        sortOrder: 2,
      },
      {
        id: 'taro',
        catalogModifierGroupId: 'unlisted',
        displayName: { 'zh-TW': '芋圓' },
      },
    ]);
    await db.insert(catalogModifierRule).values([
      {
        id: 'boba-pudding',
        catalogModifierId: 'boba',
        otherCatalogModifierId: 'pudding',
        kind: 'requires',
      },
      {
        id: 'boba-taro',
        catalogModifierId: 'boba',
        otherCatalogModifierId: 'taro',
        kind: 'requires',
      },
      {
        id: 'pudding-taro',
        catalogModifierId: 'pudding',
        otherCatalogModifierId: 'taro',
        kind: 'requires',
      },
      {
        id: 'jelly-boba',
        catalogModifierId: 'jelly',
        otherCatalogModifierId: 'boba',
        kind: 'excludes',
      },
      {
        id: 'taro-jelly',
        catalogModifierId: 'taro',
        otherCatalogModifierId: 'jelly',
        kind: 'excludes',
      },
    ]);

    try {
      const rulesOf = (
        groups: {
          modifiers: {
            id: string;
            requiresModifierIds: string[];
            requiredModifiersMissing: boolean;
            excludesModifierIds: string[];
          }[];
        }[],
      ) =>
        groups[0].modifiers.map(
          ({
            id,
            requiresModifierIds,
            requiredModifiersMissing,
            excludesModifierIds,
          }) => [
            id,
            requiresModifierIds,
            requiredModifiersMissing,
            excludesModifierIds,
          ],
        );
      const rulesOfLatte = async () => {
        const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
        const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
        return [
          rulesOf(sections.get('drinks')?.menuItems[0].modifierGroups ?? []),
          rulesOf(
            sections.get('tea')?.menuItems[0].addOns[0].menuItems[0]
              .modifierGroups ?? [],
          ),
        ];
      };
      const expected = [
        ['boba', ['pudding'], false, ['jelly']],
        ['jelly', [], false, ['boba']],
        ['pudding', [], true, []],
      ];

      expect(await rulesOfLatte()).toEqual([expected, expected]);

      await db.insert(catalogItemExcludedModifier).values({
        id: 'latte-no-pudding',
        catalogItemId: 'latte',
        catalogModifierId: 'pudding',
      });
      const withoutPudding = [
        ['boba', [], true, ['jelly']],
        ['jelly', [], false, ['boba']],
        ['pudding', [], true, []],
      ];

      expect(await rulesOfLatte()).toEqual([withoutPudding, withoutPudding]);
    } finally {
      await db.delete(catalogItemExcludedModifier);
      await db.delete(catalogModifierRule);
      await db.delete(catalogModifier).where(eq(catalogModifier.id, 'pudding'));
      await db
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, 'unlisted'));
    }
  });

  it('門市售價沒填時帶品牌建議價與促銷，品牌停售或門市隱藏的分類不出現', async () => {
    const db = drizzle(client, { schema });
    const promo = {
      price: '130.00',
      validFrom: '2026-01-01',
      validThrough: '2099-12-31',
    };
    await db
      .update(catalogItem)
      .set({ suggestedPrice: '150.00', priceSpecification: promo })
      .where(eq(catalogItem.id, 'latte'));
    await db.insert(offer).values({ id: 'latte-offer', menuItemId: 'latte' });

    try {
      const sectionsOf = async () =>
        (await service.findOrderMenu(ORG, 'zh-TW'))?.sections.map(
          ({ id, menuItems }) => [id, menuItems.map((item) => item.id)],
        );
      const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
      const latte = orderMenu?.sections.find(({ id }) => id === 'drinks')
        ?.menuItems[0];

      expect(latte?.offers).toMatchObject([
        { id: 'latte-offer', price: '150', priceSpecification: promo },
      ]);

      await db
        .update(catalogItem)
        .set({ discontinued: true })
        .where(eq(catalogItem.id, 'oolong'));
      expect(await sectionsOf()).toEqual([['drinks', ['latte']]]);

      await db
        .update(catalogItem)
        .set({ discontinued: false })
        .where(eq(catalogItem.id, 'oolong'));
      await db
        .update(menuSection)
        .set({ hidden: true })
        .where(eq(menuSection.id, 'drinks'));
      expect(await sectionsOf()).toEqual([]);
    } finally {
      await db
        .update(menuSection)
        .set({ hidden: false })
        .where(eq(menuSection.id, 'drinks'));
      await db.update(catalogItem).set({
        discontinued: false,
        suggestedPrice: null,
        priceSpecification: null,
      });
      await db.delete(offer).where(eq(offer.id, 'latte-offer'));
    }
  });

  it('門市沒填售價而促銷不在期間內時帶進行中的品牌促銷，與下單計價相同', async () => {
    const db = drizzle(client, { schema });
    const storePromo = {
      price: '120.00',
      validFrom: '2026-01-01',
      validThrough: '2099-12-31',
    };
    const brandPromo = { ...storePromo, price: '130.00' };
    await db
      .update(catalogItem)
      .set({ suggestedPrice: '150.00', priceSpecification: brandPromo })
      .where(eq(catalogItem.id, 'latte'));
    await db.insert(offer).values({ id: 'latte-offer', menuItemId: 'latte' });
    const promoWith = async (priceSpecification: typeof storePromo) => {
      await db
        .update(offer)
        .set({ priceSpecification })
        .where(eq(offer.id, 'latte-offer'));
      return (await service.findOrderMenu(ORG, 'zh-TW'))?.sections.find(
        ({ id }) => id === 'drinks',
      )?.menuItems[0].offers[0].priceSpecification;
    };

    try {
      expect(await promoWith(storePromo)).toEqual(storePromo);
      expect(
        await promoWith({ ...storePromo, validThrough: '2026-01-02' }),
      ).toEqual(brandPromo);
      const upcoming = { ...storePromo, validFrom: '2099-12-01' };
      expect(await promoWith(upcoming)).toEqual(brandPromo);
      expect(await promoWith({ ...storePromo, price: '160.00' })).toEqual(
        brandPromo,
      );

      await db
        .update(catalogItem)
        .set({
          priceSpecification: { ...brandPromo, validThrough: '2026-01-02' },
        })
        .where(eq(catalogItem.id, 'latte'));
      expect(await promoWith(upcoming)).toEqual(upcoming);

      await db
        .update(catalogItem)
        .set({ priceSpecification: null })
        .where(eq(catalogItem.id, 'latte'));
      expect(await promoWith({ ...storePromo, price: '160.00' })).toBeNull();
    } finally {
      await db
        .update(catalogItem)
        .set({ suggestedPrice: null, priceSpecification: null });
      await db.delete(offer).where(eq(offer.id, 'latte-offer'));
    }
  });

  it('門市與品牌都沒有有效的售價時回報售完，因為下單會被拒絕；有促銷價就照常供應', async () => {
    const db = drizzle(client, { schema });
    await db.insert(offer).values({ id: 'latte-offer', menuItemId: 'latte' });
    const offerOf = async () =>
      (await service.findOrderMenu(ORG, 'zh-TW'))?.sections.find(
        ({ id }) => id === 'drinks',
      )?.menuItems[0].offers[0];
    const setPromo = (validThrough: string) =>
      db
        .update(catalogItem)
        .set({
          priceSpecification: {
            price: '130.00',
            validFrom: '2026-01-01',
            validThrough,
          },
        })
        .where(eq(catalogItem.id, 'latte'));

    try {
      expect(await offerOf()).toMatchObject({
        price: null,
        availability: 'SoldOut',
      });

      await setPromo('2026-01-02');
      expect(await offerOf()).toMatchObject({ availability: 'SoldOut' });

      await setPromo('2099-12-31');
      expect((await offerOf())?.availability).not.toBe('SoldOut');

      await db
        .update(catalogItem)
        .set({ priceSpecification: null, suggestedPrice: '0.00' })
        .where(eq(catalogItem.id, 'latte'));
      expect((await offerOf())?.availability).not.toBe('SoldOut');
    } finally {
      await db
        .update(catalogItem)
        .set({ suggestedPrice: null, priceSpecification: null });
      await db.delete(offer).where(eq(offer.id, 'latte-offer'));
    }
  });

  it('排序值相同時，依 id 排出固定順序', async () => {
    const db = drizzle(client, { schema });
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('tied', 'Tied', 'tied', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db
      .insert(menu)
      .values({ id: 'tied-menu', organizationId: 'tied', name: {} });
    await seedStoreMenu(db as unknown as DrizzleDB, {
      sections: ['s-c', 's-a', 's-b'].map((id) => ({
        id,
        menuId: 'tied-menu',
        name: {},
      })),
      items: [
        ['i-c', 's-a'],
        ['i-a', 's-a'],
        ['i-b', 's-a'],
        ['i-in-b', 's-b'],
        ['i-in-c', 's-c'],
      ].map(([id, catalogSectionId]) => ({
        id,
        menuId: 'tied-menu',
        catalogSectionId,
        name: {},
      })),
      modifierGroups: [{ id: 'tied-group', displayName: {} }],
      modifiers: ['m-c', 'm-a', 'm-b'].map((id) => ({
        id,
        menuId: 'tied-menu',
        catalogModifierGroupId: 'tied-group',
        displayName: {},
      })),
      itemModifierGroups: [
        {
          id: 'tied-link',
          catalogItemId: 'i-a',
          catalogModifierGroupId: 'tied-group',
        },
      ],
    });

    const orderMenu = await service.findOrderMenu('tied', 'zh-TW');
    const section = orderMenu?.sections.find(({ id }) => id === 's-a');
    const item = section?.menuItems.find(({ id }) => id === 'i-a');

    expect(orderMenu?.sections.map(({ id }) => id)).toEqual([
      's-a',
      's-b',
      's-c',
    ]);
    expect(section?.menuItems.map(({ id }) => id)).toEqual([
      'i-a',
      'i-b',
      'i-c',
    ]);
    expect(item?.modifierGroups[0].modifiers.map(({ id }) => id)).toEqual([
      'm-a',
      'm-b',
      'm-c',
    ]);
  });
});
