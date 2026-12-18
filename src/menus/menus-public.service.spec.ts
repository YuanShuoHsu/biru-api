import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { eq } from 'drizzle-orm';
import { createPGlite } from '../../test/pglite.js';
import {
  catalogItem,
  catalogItemExcludedModifier,
  catalogModifier,
  catalogModifierGroup,
  catalogModifierRule,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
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
import { withImageUrl } from '../images/image-url.js';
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

const MENU_IMAGE = 'data:image/png;base64,iVBORw0KGgo=';
const SECTION_IMAGE = 'data:image/jpeg;base64,/9j/4AAQ';
const LATTE_IMAGE = 'data:image/webp;base64,UklGRg==';
const OOLONG_IMAGE = 'data:image/bmp;base64,Qk0=';
const BOBA_IMAGE = 'data:image/png;base64,Qm9iYQ==';

describe('PublicMenusService.findOrderMenu', () => {
  let client: PGlite;
  let service: PublicMenusService;
  const queries: string[] = [];

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, {
      schema,
      logger: { logQuery: (query) => queries.push(query) },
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
    await db.insert(menuSection).values([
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
        parentSectionId: 'drinks',
        name: { 'zh-TW': '茶' },
        sortOrder: 0,
      },
    ]);
    await db.insert(menuItem).values([
      {
        id: 'latte',
        menuId: 'menu',
        menuSectionId: 'drinks',
        name: { 'zh-TW': '拿鐵' },
        image: LATTE_IMAGE,
        sortOrder: 0,
      },
      {
        id: 'oolong',
        menuId: 'menu',
        menuSectionId: 'tea',
        name: { 'zh-TW': '烏龍茶' },
        image: OOLONG_IMAGE,
        sortOrder: 0,
      },
    ]);
    await db.insert(menuItemAddOn).values([
      { id: 'latte-tea', menuItemId: 'latte', addOnMenuItemId: 'oolong' },
      { id: 'oolong-latte', menuItemId: 'oolong', addOnMenuItemId: 'latte' },
      {
        id: 'oolong-drinks',
        menuItemId: 'oolong',
        addOnMenuSectionId: 'drinks',
        sortOrder: 1,
      },
    ]);
    await db.insert(modifierGroup).values({
      id: 'extras',
      menuId: 'menu',
      displayName: { 'zh-TW': '加料' },
    });
    await db.insert(menuItemModifierGroup).values({
      id: 'latte-extras',
      menuItemId: 'latte',
      modifierGroupId: 'extras',
    });
    await db.insert(modifier).values([
      {
        id: 'boba',
        modifierGroupId: 'extras',
        displayName: { 'zh-TW': '珍珠' },
        image: BOBA_IMAGE,
        sortOrder: 0,
      },
      {
        id: 'jelly',
        modifierGroupId: 'extras',
        displayName: { 'zh-TW': '仙草' },
        sortOrder: 1,
      },
    ]);
  });

  afterAll(async () => {
    await client.close();
  });

  it('讀菜單前先補做這間門市的每日限量恢復', async () => {
    resetDailyLimits.mockClear();

    await service.findOrderMenu(ORG, 'zh-TW');

    expect(resetDailyLimits).toHaveBeenCalledWith(ORG);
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

  it('builds the same image urls as hashing the image in node, without loading it', async () => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
    const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
    const latte = sections.get('drinks')?.menuItems[0];
    const oolong = sections.get('tea')?.menuItems[0];

    expect(orderMenu?.imageUrl).toBe(
      withImageUrl('menu', { id: 'menu', image: MENU_IMAGE }).imageUrl,
    );
    expect(sections.get('drinks')?.imageUrl).toBe(
      withImageUrl('menuSection', { id: 'drinks', image: SECTION_IMAGE })
        .imageUrl,
    );
    expect(latte?.imageUrl).toBe(
      withImageUrl('menuItem', { id: 'latte', image: LATTE_IMAGE }).imageUrl,
    );
    expect(oolong?.imageUrl).toBeNull();
    expect(sections.get('tea')?.imageUrl).toBeNull();
    expect(oolong?.addOns[0].menuItems[0].imageUrl).toBe(latte?.imageUrl);
    expect(oolong?.addOns[1].menuItems.map(({ imageUrl }) => imageUrl)).toEqual(
      [latte?.imageUrl],
    );
    expect(latte?.addOns[0].menuItems[0].imageUrl).toBeNull();
    expect(latte).not.toHaveProperty('image');
    expect(latte).not.toHaveProperty('imageRef');
  });

  it('never selects the image of a section offered as an add-on', async () => {
    queries.length = 0;
    await service.findOrderMenu(ORG, 'zh-TW');

    const sql = queries.join('\n');
    expect(sql).toMatch(/_addOnMenuSection"\./);
    expect(sql).not.toMatch(/_addOnMenuSection"\."image"/);
  });

  it('returns modifier image urls instead of the image, also under add-on items', async () => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
    const sections = new Map(orderMenu?.sections.map((s) => [s.id, s]));
    const [boba, jelly] =
      sections.get('drinks')?.menuItems[0].modifierGroups[0].modifiers ?? [];

    expect(boba.imageUrl).toBe(
      withImageUrl('modifier', { id: 'boba', image: BOBA_IMAGE }).imageUrl,
    );
    expect(jelly.imageUrl).toBeNull();
    expect(boba).not.toHaveProperty('image');
    expect(boba).not.toHaveProperty('imageRef');
    expect(
      sections.get('tea')?.menuItems[0].addOns[0].menuItems[0].modifierGroups[0]
        .modifiers[0].imageUrl,
    ).toBe(boba.imageUrl);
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
      };

      expect(latte?.labels).toEqual(latteLabels);
      expect(oolong?.labels).toEqual(UNDERIVABLE_LABELS);
      expect(oolong?.addOns[0].menuItems[0].labels).toEqual(latteLabels);
      expect(boba.labels).toMatchObject({
        vegetarianCategory: 'Vegan',
        derivable: true,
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

  it('選項回傳品牌目錄設定的可選溫度，沒設定或沒接上目錄的為 null，加購品項底下也是', async () => {
    const db = drizzle(client, { schema });
    await db.insert(catalogModifierGroup).values({
      id: 'catalog-extras',
      displayName: { 'zh-TW': '加料' },
    });
    await db.insert(catalogModifier).values([
      {
        id: 'catalog-boba',
        catalogModifierGroupId: 'catalog-extras',
        displayName: { 'zh-TW': '珍珠' },
        servingTemperatures: ['Iced'],
      },
      {
        id: 'catalog-jelly',
        catalogModifierGroupId: 'catalog-extras',
        displayName: { 'zh-TW': '仙草' },
      },
    ]);
    await db
      .update(modifier)
      .set({ catalogModifierId: 'catalog-boba' })
      .where(eq(modifier.id, 'boba'));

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
        .update(modifier)
        .set({ catalogModifierId: null })
        .where(eq(modifier.id, 'boba'));
      await db
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, 'catalog-extras'));
    }
  });

  it('品項與加購品項回傳在這個品項停用的門市選項 id，沒有停用的為空陣列', async () => {
    const db = drizzle(client, { schema });
    await db.insert(catalogItem).values([
      { id: 'catalog-latte', name: { 'zh-TW': '拿鐵' } },
      { id: 'catalog-oolong', name: { 'zh-TW': '烏龍茶' } },
    ]);
    await db.insert(catalogModifierGroup).values({
      id: 'catalog-extras',
      displayName: { 'zh-TW': '加料' },
    });
    await db.insert(catalogModifier).values([
      {
        id: 'catalog-boba',
        catalogModifierGroupId: 'catalog-extras',
        displayName: { 'zh-TW': '珍珠' },
      },
      {
        id: 'catalog-jelly',
        catalogModifierGroupId: 'catalog-extras',
        displayName: { 'zh-TW': '仙草' },
      },
    ]);
    await db.insert(catalogItemExcludedModifier).values({
      id: 'latte-no-boba',
      catalogItemId: 'catalog-latte',
      catalogModifierId: 'catalog-boba',
    });
    for (const [id, catalogItemId] of [
      ['latte', 'catalog-latte'],
      ['oolong', 'catalog-oolong'],
    ])
      await db
        .update(menuItem)
        .set({ catalogItemId })
        .where(eq(menuItem.id, id));
    for (const id of ['boba', 'jelly'])
      await db
        .update(modifier)
        .set({ catalogModifierId: `catalog-${id}` })
        .where(eq(modifier.id, id));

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
      await db.update(menuItem).set({ catalogItemId: null });
      await db.update(modifier).set({ catalogModifierId: null });
      await db
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, 'catalog-extras'));
      await db.delete(catalogItem);
    }
  });

  it('選項回傳這個品項上需要與排除的門市選項 id，排除含反向條件；需要的選項都不在品項上或被品項停用時標記，不在菜單上的選項的規則不影響，加購品項底下也是', async () => {
    const db = drizzle(client, { schema });
    await db.insert(catalogModifierGroup).values({
      id: 'catalog-extras',
      displayName: { 'zh-TW': '加料' },
    });
    await db.insert(catalogModifier).values(
      ['boba', 'jelly', 'pudding', 'taro'].map((id) => ({
        id: `catalog-${id}`,
        catalogModifierGroupId: 'catalog-extras',
        displayName: { 'zh-TW': id },
      })),
    );
    await db.insert(catalogModifierRule).values([
      {
        id: 'boba-pudding',
        catalogModifierId: 'catalog-boba',
        otherCatalogModifierId: 'catalog-pudding',
        kind: 'requires',
      },
      {
        id: 'boba-taro',
        catalogModifierId: 'catalog-boba',
        otherCatalogModifierId: 'catalog-taro',
        kind: 'requires',
      },
      {
        id: 'pudding-taro',
        catalogModifierId: 'catalog-pudding',
        otherCatalogModifierId: 'catalog-taro',
        kind: 'requires',
      },
      {
        id: 'jelly-boba',
        catalogModifierId: 'catalog-jelly',
        otherCatalogModifierId: 'catalog-boba',
        kind: 'excludes',
      },
      {
        id: 'taro-jelly',
        catalogModifierId: 'catalog-taro',
        otherCatalogModifierId: 'catalog-jelly',
        kind: 'excludes',
      },
    ]);
    await db.insert(modifier).values({
      id: 'pudding',
      modifierGroupId: 'extras',
      displayName: { 'zh-TW': '布丁' },
      sortOrder: 2,
    });
    for (const id of ['boba', 'jelly', 'pudding'])
      await db
        .update(modifier)
        .set({ catalogModifierId: `catalog-${id}` })
        .where(eq(modifier.id, id));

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

      await db
        .insert(catalogItem)
        .values({ id: 'catalog-latte', name: { 'zh-TW': '拿鐵' } });
      await db.insert(catalogItemExcludedModifier).values({
        id: 'latte-no-pudding',
        catalogItemId: 'catalog-latte',
        catalogModifierId: 'catalog-pudding',
      });
      await db
        .update(menuItem)
        .set({ catalogItemId: 'catalog-latte' })
        .where(eq(menuItem.id, 'latte'));
      const withoutPudding = [
        ['boba', [], true, ['jelly']],
        ['jelly', [], false, ['boba']],
        ['pudding', [], true, []],
      ];

      expect(await rulesOfLatte()).toEqual([withoutPudding, withoutPudding]);
    } finally {
      await db.delete(modifier).where(eq(modifier.id, 'pudding'));
      await db.update(modifier).set({ catalogModifierId: null });
      await db.update(menuItem).set({ catalogItemId: null });
      await db
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, 'catalog-extras'));
      await db.delete(catalogItem);
    }
  });

  it('排序值與 offer 建立時間相同時，依 id 排出固定順序', async () => {
    const db = drizzle(client, { schema });
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('tied', 'Tied', 'tied', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db
      .insert(menu)
      .values({ id: 'tied-menu', organizationId: 'tied', name: {} });
    await db.insert(menuSection).values(
      ['s-c', 's-a', 's-b'].map((id) => ({
        id,
        menuId: 'tied-menu',
        name: {},
      })),
    );
    await db.insert(menuItem).values(
      [
        ['i-c', 's-a'],
        ['i-a', 's-a'],
        ['i-b', 's-a'],
        ['i-in-b', 's-b'],
        ['i-in-c', 's-c'],
      ].map(([id, menuSectionId]) => ({
        id,
        menuId: 'tied-menu',
        menuSectionId,
        name: {},
      })),
    );
    const createdAt = new Date('2026-01-01T00:00:00Z');
    await db.insert(offer).values(
      ['o-c', 'o-a', 'o-b'].map((id) => ({
        id,
        menuItemId: 'i-a',
        createdAt,
      })),
    );
    await db
      .insert(modifierGroup)
      .values({ id: 'tied-group', menuId: 'tied-menu', displayName: {} });
    await db.insert(menuItemModifierGroup).values({
      id: 'tied-link',
      menuItemId: 'i-a',
      modifierGroupId: 'tied-group',
    });
    await db.insert(modifier).values(
      ['m-c', 'm-a', 'm-b'].map((id) => ({
        id,
        modifierGroupId: 'tied-group',
        displayName: {},
      })),
    );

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
    expect(item?.offers.map(({ id }) => id)).toEqual(['o-a', 'o-b', 'o-c']);
    expect(item?.modifierGroups[0].modifiers.map(({ id }) => id)).toEqual([
      'm-a',
      'm-b',
      'm-c',
    ]);
  });
});
