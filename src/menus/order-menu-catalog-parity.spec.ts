import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrateStore } from '../../scripts/menu-catalog-migration.js';
import { LegacyPublicMenusService } from '../../test/legacy-order-menu.js';
import { createPGlite } from '../../test/pglite.js';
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
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { MenuItemSalesService } from '../orders/menu-item-sales.service.js';

import { PublicMenusService } from './menus-public.service.js';

const ORG = 'org';

// 舊實作把資料列整列展開回傳，多帶了不在回應格式裡的內部欄位；新實作只回傳回應格式的欄位
const LEGACY_ONLY_KEYS = new Set([
  'autoSoldOut',
  'catalogItemId',
  'catalogModifierId',
  'catalogSectionId',
  'dailyLimitResetOn',
  'hidden',
  'kitchenStationId',
  'menuId',
]);

// 只比對新回應有的欄位，並記下舊回應多出來的欄位名稱。
// 加價在舊實作裡經巢狀查詢轉成 "10"，新實作讀覆寫列是 "10.00"，用戶端都以 Number() 解析，比數值
const project = (
  legacy: unknown,
  current: unknown,
  dropped: Set<string>,
): unknown => {
  if (Array.isArray(legacy) && Array.isArray(current))
    return legacy.map((entry, index) =>
      project(entry, current[index], dropped),
    );
  if (
    legacy &&
    current &&
    typeof legacy === 'object' &&
    typeof current === 'object' &&
    !(legacy instanceof Date)
  )
    return Object.fromEntries(
      Object.entries(legacy).flatMap(([key, value]) => {
        if (!(key in current)) {
          dropped.add(key);
          return [];
        }
        return [
          [
            key,
            project(value, (current as Record<string, unknown>)[key], dropped),
          ],
        ];
      }),
    );
  return legacy;
};

const normalizePrices = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (key, entry: unknown) =>
    key === 'priceAdjustment' && typeof entry === 'string'
      ? Number(entry)
      : entry,
  );

const imageOf = (id: string) => `https://images.example.com/${id}.png`;

// 同一份舊菜單資料，搬到品牌目錄後，新的點餐菜單要和改讀目錄前的實作回傳一樣的結果。
// 圖片用網址，避免圖片路徑的種類（menuItem 與 catalogItem）不同造成差異。
describe('點餐菜單改讀品牌目錄後與舊實作一致', () => {
  let client: PGlite;
  let services: [PublicMenusService, LegacyPublicMenusService];

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const sales = {
      getSalesByMenuItemId: () =>
        Promise.resolve(
          new Map([
            ['latte', 12],
            ['oolong', 3],
          ]),
        ),
    } as unknown as MenuItemSalesService;
    const stock = {
      resetDailyLimits: () => Promise.resolve(0),
    } as unknown as MenuStockService;
    services = [
      new PublicMenusService(db as unknown as DrizzleDB, sales, stock),
      new LegacyPublicMenusService(db as unknown as DrizzleDB, sales, stock),
    ];

    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(menu).values({
      id: 'menu',
      organizationId: ORG,
      name: { 'zh-TW': '菜單', en: 'Menu' },
      image: imageOf('menu'),
    });
    await db.insert(menuSection).values([
      {
        id: 'drinks',
        menuId: 'menu',
        name: { 'zh-TW': '飲品', en: 'Drinks' },
        description: { 'zh-TW': '現做飲品' },
        image: imageOf('drinks'),
        sortOrder: 1,
      },
      {
        id: 'tea',
        menuId: 'menu',
        parentSectionId: 'drinks',
        name: { 'zh-TW': '茶' },
        sortOrder: 0,
      },
      { id: 'food', menuId: 'menu', name: { 'zh-TW': '點心' }, sortOrder: 2 },
      { id: 'empty', menuId: 'menu', name: { 'zh-TW': '空' }, sortOrder: 3 },
    ]);
    await db.insert(menuItem).values([
      {
        id: 'latte',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '拿鐵', en: 'Latte' },
        description: { 'zh-TW': '濃縮加牛奶' },
        image: imageOf('latte'),
        servingTemperatures: ['Hot', 'Iced'],
        recommendedServingTemperatureLevel: 'LessIce',
        sweetness: 'Adjustable',
        recommendedSweetnessLevel: 'HalfSugar',
        suitableForDiet: ['LowFatDiet'],
        availableModes: ['counter', 'dineIn'],
        sortOrder: 0,
      },
      {
        id: 'mocha',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '摩卡' },
        sweetness: 'Fixed',
        fixedSweetnessLevel: 'LessSugar',
        sortOrder: 1,
      },
      {
        id: 'retired',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '停售品' },
        sortOrder: 2,
      },
      {
        id: 'oolong',
        menuId: 'menu',
        menuSectionId: 'tea',
        name: { 'zh-TW': '烏龍茶' },
        servingTemperatures: ['Iced'],
        nutrition: { calories: '120 kcal' },
      },
      {
        id: 'cookie',
        menuId: 'menu',
        menuSectionId: 'food',
        name: { 'zh-TW': '餅乾' },
      },
      {
        id: 'plain',
        menuId: 'menu',
        menuSectionId: 'food',
        name: { 'zh-TW': '沒有價格' },
        sortOrder: 1,
      },
    ]);
    const createdAt = new Date('2026-01-01T00:00:00Z');
    await db.insert(offer).values([
      {
        id: 'latte-offer',
        menuItemId: 'latte',
        price: '120.00',
        eligibleQuantity: { maxValue: 3 },
        dailyLimit: 20,
        inventoryLevel: { value: 8 },
        availableHours: 'Mo-Fr 08:00-18:00',
        deliveryLeadTimeMinutes: 5,
        createdAt,
      },
      {
        id: 'mocha-offer',
        menuItemId: 'mocha',
        price: '130.00',
        availability: 'SoldOut',
        createdAt,
      },
      {
        id: 'retired-offer',
        menuItemId: 'retired',
        price: '90.00',
        availability: 'Discontinued',
        createdAt,
      },
      {
        id: 'oolong-offer',
        menuItemId: 'oolong',
        price: '60.00',
        priceSpecification: {
          price: '50.00',
          validFrom: '2026-01-01',
          validThrough: '2099-12-31',
        },
        createdAt,
      },
      {
        id: 'oolong-offer-later',
        menuItemId: 'oolong',
        price: '70.00',
        createdAt: new Date('2026-02-01T00:00:00Z'),
      },
      { id: 'cookie-offer', menuItemId: 'cookie', price: '45.00', createdAt },
    ]);
    await db.insert(menuItemAddOn).values([
      { id: 'latte-cookie', menuItemId: 'latte', addOnMenuItemId: 'cookie' },
      {
        id: 'oolong-drinks',
        menuItemId: 'oolong',
        addOnMenuSectionId: 'drinks',
      },
      {
        id: 'oolong-cookie',
        menuItemId: 'oolong',
        addOnMenuItemId: 'cookie',
        sortOrder: 1,
      },
      {
        id: 'cookie-retired',
        menuItemId: 'cookie',
        addOnMenuItemId: 'retired',
      },
    ]);
    await db.insert(modifierGroup).values([
      {
        id: 'extras',
        menuId: 'menu',
        displayName: { 'zh-TW': '加料', en: 'Toppings' },
        maxSelectionCount: 2,
      },
      {
        id: 'size',
        menuId: 'menu',
        displayName: { 'zh-TW': '尺寸' },
        minSelectionCount: 1,
        maxSelectionCount: 1,
        sortOrder: 1,
      },
    ]);
    await db.insert(menuItemModifierGroup).values([
      { id: 'latte-extras', menuItemId: 'latte', modifierGroupId: 'extras' },
      {
        id: 'latte-size',
        menuItemId: 'latte',
        modifierGroupId: 'size',
        sortOrder: 1,
      },
      { id: 'oolong-extras', menuItemId: 'oolong', modifierGroupId: 'extras' },
      { id: 'cookie-size', menuItemId: 'cookie', modifierGroupId: 'size' },
    ]);
    await db.insert(modifier).values([
      {
        id: 'boba',
        modifierGroupId: 'extras',
        displayName: { 'zh-TW': '珍珠' },
        image: imageOf('boba'),
        priceAdjustment: '10.00',
        eligibleQuantity: { maxValue: 2 },
      },
      {
        id: 'jelly',
        modifierGroupId: 'extras',
        displayName: { 'zh-TW': '仙草' },
        availability: 'SoldOut',
        availableModes: ['counter'],
        sortOrder: 1,
      },
      {
        id: 'gone',
        modifierGroupId: 'extras',
        displayName: { 'zh-TW': '已停售' },
        availability: 'Discontinued',
        sortOrder: 2,
      },
      { id: 'small', modifierGroupId: 'size', displayName: { 'zh-TW': '小' } },
      {
        id: 'large',
        modifierGroupId: 'size',
        displayName: { 'zh-TW': '大' },
        priceAdjustment: '15.00',
        dailyLimit: 5,
        inventoryLevel: { value: 3 },
        sortOrder: 1,
      },
    ]);

    // 食譜綁在門市的上架列與覆寫列上，用來比對兩邊推算的標示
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

    await migrateStore(db as unknown as DrizzleDB, 'menu', null, {
      apply: true,
      log: () => {},
    });
  });

  afterAll(async () => {
    await client.close();
  });

  it.each(['zh-TW', 'en'] as const)('%s 的點餐菜單相同', async (lang) => {
    const [catalogMenu, legacyMenu] = await Promise.all(
      services.map((service) => service.findOrderMenu(ORG, lang)),
    );

    const dropped = new Set<string>();
    const comparable = project(legacyMenu, catalogMenu, dropped);

    expect(legacyMenu?.sections.length).toBeGreaterThan(0);
    expect([...dropped].filter((key) => !LEGACY_ONLY_KEYS.has(key))).toEqual(
      [],
    );
    expect(normalizePrices(catalogMenu)).toEqual(normalizePrices(comparable));
    expect(JSON.stringify(catalogMenu)).toContain('"derivable":true');
  });
});
