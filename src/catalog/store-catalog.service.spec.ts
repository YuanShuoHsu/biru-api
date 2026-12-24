import { PGlite } from '@electric-sql/pglite';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import {
  catalogItem,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import {
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
} from '../db/schema/menus.js';
import { orderModeEnum } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { UNDERIVABLE_LABELS } from '../inventory/recipe-labels.js';

import { StoreCatalogService } from './store-catalog.service.js';

const ORG = 'org';
const OTHER_ORG = 'other-org';

const name = (text: string) => ({ 'zh-TW': text });

describe('StoreCatalogService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: StoreCatalogService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new StoreCatalogService(db as unknown as DrizzleDB);
    for (const [id, slug] of [
      [ORG, 'biru'],
      [OTHER_ORG, 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    await db.insert(menu).values([
      { id: 'menu', organizationId: ORG, name: name('菜單') },
      { id: 'other-menu', organizationId: OTHER_ORG, name: name('菜單') },
    ]);
    await db.insert(catalogSection).values([
      { id: 'drinks', name: name('飲品'), sortOrder: 0 },
      { id: 'food', name: name('餐點'), sortOrder: 1 },
      {
        id: 'local',
        ownerOrganizationId: ORG,
        name: name('本店限定'),
        sortOrder: 0,
      },
      {
        id: 'other-local',
        ownerOrganizationId: OTHER_ORG,
        name: name('他店限定'),
        sortOrder: 0,
      },
    ]);
    await db.insert(catalogItem).values([
      {
        id: 'latte',
        catalogSectionId: 'drinks',
        name: name('拿鐵'),
        suggestedPrice: '120.00',
        sortOrder: 1,
      },
      {
        id: 'americano',
        catalogSectionId: 'drinks',
        name: name('美式'),
        suggestedPrice: '90.00',
        sortOrder: 0,
      },
      {
        id: 'bagel',
        catalogSectionId: 'food',
        name: name('貝果'),
        suggestedPrice: '80.00',
        discontinued: true,
      },
      {
        id: 'mocha',
        catalogSectionId: 'drinks',
        name: name('摩卡'),
        suggestedPrice: '140.00',
        sortOrder: 2,
      },
      {
        id: 'local-tea',
        ownerOrganizationId: ORG,
        catalogSectionId: 'local',
        name: name('本店烏龍'),
      },
      {
        id: 'other-tea',
        ownerOrganizationId: OTHER_ORG,
        catalogSectionId: 'other-local',
        name: name('他店紅茶'),
      },
    ]);
    await db.insert(menuItem).values([
      {
        id: 'mi-latte',
        menuId: 'menu',
        catalogItemId: 'latte',
      },
      {
        id: 'mi-americano',
        menuId: 'menu',
        catalogItemId: 'americano',
      },
      {
        id: 'mi-mocha',
        menuId: 'menu',
        catalogItemId: 'mocha',
      },
      {
        id: 'other-mi-bagel',
        menuId: 'other-menu',
        catalogItemId: 'bagel',
      },
    ]);
    await db.insert(offer).values([
      {
        id: 'offer-latte',
        menuItemId: 'mi-latte',
        price: '130.00',
        availability: 'InStock',
      },
      {
        id: 'offer-americano',
        menuItemId: 'mi-americano',
        price: null,
        availability: 'Discontinued',
      },
      {
        id: 'other-offer-bagel',
        menuItemId: 'other-mi-bagel',
        price: '70.00',
        availability: 'InStock',
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const ids = async (query: Parameters<StoreCatalogService['items']>[1] = {}) =>
    (await service.items(ORG, Object.assign({ limit: 100 }, query))).data.map(
      ({ id }) => id,
    );

  it('lists brand items and the store’s own items, brand first in catalog order', async () => {
    const { data, total } = await service.items(ORG, { limit: 100 });

    expect(data.map(({ id }) => id)).toEqual([
      'americano',
      'latte',
      'mocha',
      'bagel',
      'local-tea',
    ]);
    expect(total).toBe(5);
    expect(data[0]).toMatchObject({
      catalogSectionName: name('飲品'),
      image: null,
    });
  });

  it('attaches the store’s listing and its first offer', async () => {
    const { data } = await service.items(ORG, { limit: 100 });
    const byId = new Map(data.map((row) => [row.id, row]));

    expect(byId.get('latte')?.listing).toMatchObject({
      menuItemId: 'mi-latte',
      listed: true,
      offer: { id: 'offer-latte', price: '130.00', priceCurrency: 'TWD' },
    });
    expect(byId.get('americano')?.listing).toMatchObject({
      menuItemId: 'mi-americano',
      listed: false,
      offer: { availability: 'Discontinued' },
    });
    expect(byId.get('mocha')?.listing).toEqual({
      menuItemId: 'mi-mocha',
      listed: true,
      offer: null,
      labels: UNDERIVABLE_LABELS,
      promoPriceIgnored: false,
    });
    expect(byId.get('bagel')?.listing).toBeNull();
    expect(byId.get('local-tea')?.listing).toBeNull();
  });

  it('flags a promo price above the suggested price as ignored', async () => {
    const ignoredWith = async (price: string) => {
      await db
        .update(offer)
        .set({
          priceSpecification: {
            price,
            validFrom: '2026-01-01',
            validThrough: '2099-12-31',
          },
        })
        .where(eq(offer.id, 'offer-americano'));
      const { data } = await service.items(ORG, { limit: 100 });
      return data.find(({ id }) => id === 'americano')?.listing
        ?.promoPriceIgnored;
    };

    try {
      expect(await ignoredWith('80.00')).toBe(false);
      expect(await ignoredWith('95.00')).toBe(true);
    } finally {
      await db
        .update(offer)
        .set({ priceSpecification: null })
        .where(eq(offer.id, 'offer-americano'));
    }
  });

  it('derives the menu labels of a listing from the store’s recipe', async () => {
    const [listing] = await db
      .select({ id: menuItem.id })
      .from(menuItem)
      .innerJoin(menu, eq(menu.id, menuItem.menuId))
      .where(
        and(eq(menuItem.catalogItemId, 'latte'), eq(menu.organizationId, ORG)),
      );
    await db.insert(ingredient).values({
      id: 'milk',
      organizationId: ORG,
      name: name('鮮奶'),
      unitCode: 'GRM',
      allergens: ['Milk'],
    });
    await db.insert(recipe).values({
      id: 'latte-recipe',
      organizationId: ORG,
      menuItemId: listing.id,
      name: name('拿鐵'),
    });
    await db.insert(recipeIngredient).values({
      id: 'latte-milk',
      recipeId: 'latte-recipe',
      ingredientId: 'milk',
      requiredQuantity: '200',
    });

    try {
      const { data } = await service.items(ORG);
      const byId = new Map(data.map((row) => [row.id, row]));

      expect(byId.get('latte')?.listing?.labels).toMatchObject({
        allergens: ['Milk'],
        derivable: true,
      });
      expect(byId.get('americano')?.listing?.labels).toEqual(
        UNDERIVABLE_LABELS,
      );
    } finally {
      await db.delete(recipe).where(eq(recipe.id, 'latte-recipe'));
      await db.delete(ingredient).where(eq(ingredient.id, 'milk'));
    }
  });

  it('pages and counts every matching item', async () => {
    const { data, total } = await service.items(ORG, { limit: 2, offset: 2 });

    expect(data.map(({ id }) => id)).toEqual(['mocha', 'bagel']);
    expect(total).toBe(5);
  });

  it('filters by listing, ownership, section, price and name', async () => {
    expect(
      await ids({
        filterField: 'listed',
        filterOperator: 'is',
        filterValue: 'true',
      }),
    ).toEqual(['latte', 'mocha']);
    expect(
      await ids({
        filterField: 'exclusive',
        filterOperator: 'is',
        filterValue: 'true',
      }),
    ).toEqual(['local-tea']);
    expect(await ids({ catalogSectionId: 'food' })).toEqual(['bagel']);
    expect(
      await ids({
        filterField: 'price',
        filterOperator: '>',
        filterValue: '100',
      }),
    ).toEqual(['latte']);
    expect(
      await ids({
        filterField: 'availability',
        filterOperator: 'is',
        filterValue: 'Discontinued',
      }),
    ).toEqual(['americano']);
    expect(await ids({ quickFilterValue: '烏龍' })).toEqual(['local-tea']);
  });

  it('finds items by price and by the listed, exclusive and discontinued labels in the quick search', async () => {
    expect(await ids({ quickFilterValue: '130' })).toEqual(['latte']);
    expect(await ids({ quickFilterValue: '140' })).toEqual(['mocha']);
    expect(
      await ids({
        quickFilterEnums: ['listed:false'],
        quickFilterValue: '未上架',
      }),
    ).toEqual(['americano', 'bagel', 'local-tea']);
    expect(
      await ids({
        quickFilterEnums: ['exclusive:true'],
        quickFilterValue: '門市獨家',
      }),
    ).toEqual(['local-tea']);
    expect(
      await ids({
        quickFilterEnums: ['discontinued:true'],
        quickFilterValue: '停止供應',
      }),
    ).toEqual(['bagel']);
  });

  it('sorts by the chosen field with empty values last', async () => {
    expect(
      await ids({ sortBy: 'suggestedPrice', sortDirection: 'desc' }),
    ).toEqual(['mocha', 'latte', 'americano', 'bagel', 'local-tea']);
    expect(await ids({ sortBy: 'price', sortDirection: 'asc' })).toEqual([
      'latte',
      'americano',
      'bagel',
      'local-tea',
      'mocha',
    ]);
  });

  it('lists brand and own sections with the store’s settings, defaults when it has none', async () => {
    await db.insert(menuSection).values([
      {
        id: 'ms-drinks',
        menuId: 'menu',
        catalogSectionId: 'drinks',
        hidden: true,
      },
      {
        id: 'other-ms-food',
        menuId: 'other-menu',
        catalogSectionId: 'food',
        hidden: true,
      },
    ]);

    const sections = await service.sections(ORG);

    expect(sections.map(({ id, settings }) => [id, settings])).toEqual([
      ['drinks', { hidden: true, kitchenStationId: null }],
      ['food', { hidden: false, kitchenStationId: null }],
      ['local', { hidden: false, kitchenStationId: null }],
    ]);
    expect(sections[0].image).toBeNull();
  });

  it('marks sections and items the customer cannot see because a parent section is hidden', async () => {
    await db.insert(catalogSection).values({
      id: 'tea',
      name: name('茶'),
      parentCatalogSectionId: 'drinks',
      sortOrder: 2,
    });
    await db.insert(catalogItem).values({
      id: 'black-tea',
      catalogSectionId: 'tea',
      name: name('紅茶'),
    });

    try {
      const sections = await service.sections(ORG);
      const { data } = await service.items(ORG, { limit: 100 });

      expect(
        sections.flatMap(({ id, hiddenByParent }) =>
          hiddenByParent ? [id] : [],
        ),
      ).toEqual(['tea']);
      expect(
        data.flatMap(({ id, catalogSectionHidden }) =>
          catalogSectionHidden ? [id] : [],
        ),
      ).toEqual(['americano', 'latte', 'mocha', 'black-tea']);
      expect(
        (await service.sections(OTHER_ORG)).some(
          ({ hiddenByParent }) => hiddenByParent,
        ),
      ).toBe(false);
    } finally {
      await db.delete(catalogItem).where(eq(catalogItem.id, 'black-tea'));
      await db.delete(catalogSection).where(eq(catalogSection.id, 'tea'));
    }
  });

  it('lists brand and own modifiers with the store’s settings, defaults when it has none', async () => {
    await db.insert(catalogModifierGroup).values([
      { id: 'milk', displayName: name('換奶') },
      {
        id: 'local-group',
        ownerOrganizationId: ORG,
        displayName: name('本店加料'),
      },
      {
        id: 'other-group',
        ownerOrganizationId: OTHER_ORG,
        displayName: name('他店加料'),
      },
    ]);
    await db.insert(catalogModifier).values([
      {
        id: 'soy',
        catalogModifierGroupId: 'milk',
        displayName: name('豆漿'),
        sortOrder: 1,
      },
      {
        id: 'oat',
        catalogModifierGroupId: 'milk',
        displayName: name('燕麥奶'),
        priceAdjustment: '20.00',
      },
      {
        id: 'pearl',
        catalogModifierGroupId: 'local-group',
        displayName: name('珍珠'),
      },
      {
        id: 'other-pearl',
        catalogModifierGroupId: 'other-group',
        displayName: name('珍珠'),
      },
    ]);
    await db.insert(modifier).values([
      {
        id: 'mo-oat',
        menuId: 'menu',
        catalogModifierId: 'oat',
        availability: 'SoldOut',
        availableModes: ['pickup'],
        dailyLimit: 5,
        priceAdjustment: '25.00',
      },
      {
        id: 'other-mo-soy',
        menuId: 'other-menu',
        catalogModifierId: 'soy',
        availability: 'SoldOut',
      },
    ]);

    const modifiers = await service.modifiers(ORG);

    expect(modifiers.map(({ id }) => id)).toEqual(['oat', 'soy', 'pearl']);
    expect(modifiers[0]).toMatchObject({
      catalogModifierGroupId: 'milk',
      catalogModifierGroupName: name('換奶'),
      ownerOrganizationId: null,
      priceAdjustment: '20.00',
      priceCurrency: 'TWD',
      settings: {
        autoSoldOut: false,
        availability: 'SoldOut',
        availableModes: ['pickup'],
        dailyLimit: 5,
        priceAdjustment: '25.00',
      },
    });
    expect(modifiers[1].settings).toEqual({
      autoSoldOut: false,
      availability: 'InStock',
      availableModes: orderModeEnum.enumValues,
      dailyLimit: null,
      eligibleQuantity: null,
      inventoryLevel: null,
      priceAdjustment: null,
    });
    expect(modifiers[2].ownerOrganizationId).toBe(ORG);
  });

  describe('listings', () => {
    it('lists every store’s listing of an item with its first offer and currency', async () => {
      await client.query(
        `update organization set currency = 'USD' where id = $1`,
        [OTHER_ORG],
      );
      await db.insert(menuItem).values({
        id: 'other-mi-latte',
        menuId: 'other-menu',
        catalogItemId: 'latte',
      });

      try {
        expect(await service.listings('latte')).toEqual([
          expect.objectContaining({
            organizationId: ORG,
            organizationSlug: 'biru',
            organizationName: 'biru',
            menuId: 'menu',
            menuItemId: 'mi-latte',
            listed: true,
            offer: expect.objectContaining({
              id: 'offer-latte',
              priceCurrency: 'TWD',
            }),
          }),
          {
            organizationId: OTHER_ORG,
            organizationSlug: 'other',
            organizationName: 'other',
            menuId: 'other-menu',
            menuItemId: 'other-mi-latte',
            listed: true,
            offer: null,
          },
        ]);
      } finally {
        await db.delete(menuItem).where(eq(menuItem.id, 'other-mi-latte'));
        await client.query(
          `update organization set currency = 'TWD' where id = $1`,
          [OTHER_ORG],
        );
      }
    });

    it('marks a discontinued offer as not listed', async () => {
      expect(await service.listings('americano')).toEqual([
        expect.objectContaining({ menuItemId: 'mi-americano', listed: false }),
      ]);
    });

    it('returns no listings for an item no store carries', async () => {
      expect(await service.listings('local-tea')).toEqual([]);
    });

    it('rejects an unknown item', async () => {
      await expect(service.listings('missing')).rejects.toMatchObject({
        response: { code: 'catalogItemNotFound' },
      });
    });
  });
});
