import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import {
  catalogItem,
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemComboGroup,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { menu, menuItem, offer } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { MenuItemSalesService } from '../orders/menu-item-sales.service.js';

import { PublicMenusService } from './menus-public.service.js';

const ORG = 'org';
const PROMO = {
  price: '80',
  validFrom: '2026-01-01',
  validThrough: '2099-12-31',
};

const CATALOG = [
  ['combo', 'combos', '100'],
  ['pasta', 'mains', '220'],
  ['steak', 'mains', '420'],
  ['americano', 'drinks', '90'],
  ['latte', 'drinks', '120'],
  ['mocha', 'drinks', '140'],
] as const;

describe('PublicMenusService.findOrderMenu：套餐與加購價', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PublicMenusService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PublicMenusService(
      db as unknown as DrizzleDB,
      {
        getSalesByMenuItemId: () => Promise.resolve(new Map()),
      } as unknown as MenuItemSalesService,
      {
        resetDailyLimits: () => Promise.resolve(0),
      } as unknown as MenuStockService,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } });
  });

  beforeEach(async () => {
    await db.insert(catalogSection).values(
      ['combos', 'mains', 'drinks'].map((id, sortOrder) => ({
        id,
        name: { 'zh-TW': id },
        sortOrder,
      })),
    );
    await db.insert(catalogItem).values(
      CATALOG.map(([id, catalogSectionId, suggestedPrice], sortOrder) => ({
        id,
        catalogSectionId,
        name: { 'zh-TW': id },
        sortOrder,
        suggestedPrice,
      })),
    );
    await db.insert(menuItem).values(
      CATALOG.map(([id]) => ({
        id: `${id}-listing`,
        menuId: 'menu',
        catalogItemId: id,
      })),
    );
    await db.insert(offer).values(
      CATALOG.map(([id]) => ({
        id: `${id}-offer`,
        menuItemId: `${id}-listing`,
        availability: 'InStock' as const,
      })),
    );
    await db.insert(catalogItemComboGroup).values([
      {
        id: 'main-group',
        catalogItemId: 'combo',
        displayName: { 'zh-TW': '主餐' },
        includedPrice: '0',
        sortOrder: 0,
      },
      {
        id: 'drink-group',
        catalogItemId: 'combo',
        displayName: { 'zh-TW': '飲品' },
        includedPrice: '90',
        sortOrder: 1,
      },
    ]);
    await db.insert(catalogItemComboChoice).values([
      {
        id: 'mains-choice',
        catalogItemComboGroupId: 'main-group',
        choiceCatalogSectionId: 'mains',
      },
      {
        id: 'mocha-choice',
        catalogItemComboGroupId: 'drink-group',
        choiceCatalogItemId: 'mocha',
        priceAdjustment: '35',
        sortOrder: 1,
      },
      {
        id: 'drinks-choice',
        catalogItemComboGroupId: 'drink-group',
        choiceCatalogSectionId: 'drinks',
        sortOrder: 0,
      },
    ]);
  });

  afterEach(async () => {
    await db.delete(menuItem);
    await db.delete(catalogItem);
    await db.delete(catalogSection);
  });

  afterAll(async () => {
    await client.close();
  });

  const itemOf = async (id: string) => {
    const orderMenu = await service.findOrderMenu(ORG, 'zh-TW');
    return orderMenu!.sections
      .flatMap(({ menuItems }) => menuItems)
      .find((item) => item.id === `${id}-listing`)!;
  };
  const choicesOf = async () =>
    (await itemOf('combo')).comboGroups.map(({ menuItems }) =>
      menuItems.map(({ id, surcharge }) => [id, surcharge]),
    );
  const setOffer = (id: string, values: Partial<typeof offer.$inferInsert>) =>
    db
      .update(offer)
      .set(values)
      .where(eq(offer.id, `${id}-offer`));

  it('展開群組的品項並算出加價：指定的加價優先，其餘補足超過已含金額的差額', async () => {
    const combo = await itemOf('combo');

    expect(combo.comboGroups.map(({ displayName }) => displayName)).toEqual([
      '主餐',
      '飲品',
    ]);
    expect(await choicesOf()).toEqual([
      [
        ['pasta-listing', '220.00'],
        ['steak-listing', '420.00'],
      ],
      [
        ['americano-listing', '0.00'],
        ['latte-listing', '30.00'],
        ['mocha-listing', '35.00'],
      ],
    ]);
    expect(combo.minComboSurcharge).toBe('220.00');
    expect(combo.offers[0]).toMatchObject({
      price: '100',
      availability: 'InStock',
    });
  });

  it('差額照本店單點價算，不看促銷價；沒設已含金額就不加價', async () => {
    await setOffer('latte', { price: '130' });
    await db
      .update(catalogItem)
      .set({ priceSpecification: PROMO })
      .where(eq(catalogItem.id, 'pasta'));
    expect(await choicesOf()).toMatchObject([
      [['pasta-listing', '220.00'], {}],
      [{}, ['latte-listing', '40.00'], {}],
    ]);

    await db.update(catalogItemComboGroup).set({ includedPrice: null });
    expect((await itemOf('combo')).minComboSurcharge).toBe('0.00');
  });

  it('不是套餐的品項沒有群組，也沒有最低加價', async () => {
    expect(await itemOf('pasta')).toMatchObject({
      comboGroups: [],
      minComboSurcharge: null,
      minComboSurchargesByMode: [],
      offers: [{ availability: 'InStock' }],
    });
  });

  it('最便宜的選項售完時起價改用下一個；必選群組可選的不夠時套餐售完', async () => {
    await setOffer('pasta', { availability: 'SoldOut' });
    const combo = await itemOf('combo');
    expect(combo.minComboSurcharge).toBe('420.00');
    expect(combo.offers[0].availability).toBe('InStock');
    expect(combo.comboGroups[0].menuItems[0].offers[0].availability).toBe(
      'SoldOut',
    );

    await setOffer('steak', { availability: 'SoldOut' });
    const soldOut = await itemOf('combo');
    expect(soldOut.offers[0].availability).toBe('SoldOut');
    expect(soldOut.minComboSurcharge).toBe('220.00');

    await db
      .update(catalogItemComboGroup)
      .set({ minSelectionCount: 0 })
      .where(eq(catalogItemComboGroup.id, 'main-group'));
    const optional = await itemOf('combo');
    expect(optional.offers[0].availability).toBe('InStock');
    expect(optional.minComboSurcharge).toBe('0.00');
  });

  it('要選的數量比可選的品項多時售完，因為同一個品項只能選一次', async () => {
    await db
      .update(catalogItemComboGroup)
      .set({ minSelectionCount: 2, maxSelectionCount: 2 })
      .where(eq(catalogItemComboGroup.id, 'main-group'));
    expect((await itemOf('combo')).minComboSurcharge).toBe('640.00');

    await setOffer('steak', { availability: 'Discontinued' });
    expect(await itemOf('combo')).toMatchObject({
      minComboSurcharge: null,
      offers: [{ availability: 'SoldOut' }],
    });
  });

  it('起價依點餐模式各自計算；沒有一種模式能選齊必選群組時售完', async () => {
    const setModes = (id: string, availableModes: ('dineIn' | 'pickup')[]) =>
      db
        .update(menuItem)
        .set({ availableModes })
        .where(eq(menuItem.id, `${id}-listing`));
    await setModes('pasta', ['dineIn']);
    await setModes('steak', ['pickup']);
    await setModes('americano', ['pickup']);
    await setModes('latte', ['dineIn']);
    await setModes('mocha', ['pickup']);
    expect(await itemOf('combo')).toMatchObject({
      minComboSurcharge: '250.00',
      minComboSurchargesByMode: [
        { mode: 'dineIn', surcharge: '250.00' },
        { mode: 'pickup', surcharge: '420.00' },
      ],
    });

    await setOffer('steak', { availability: 'SoldOut' });
    expect((await itemOf('combo')).minComboSurchargesByMode).toEqual([
      { mode: 'dineIn', surcharge: '250.00' },
    ]);
    await setOffer('steak', { availability: 'InStock' });

    await setModes('steak', ['dineIn']);
    await setModes('latte', ['pickup']);
    expect(await itemOf('combo')).toMatchObject({
      minComboSurchargesByMode: [],
      offers: [{ availability: 'SoldOut' }],
    });
  });

  it('沒有單點價的品項不能選，下架的不列出，套餐不會是另一個套餐或加購的選項', async () => {
    await db
      .update(catalogItem)
      .set({ suggestedPrice: null, priceSpecification: PROMO })
      .where(eq(catalogItem.id, 'pasta'));
    await setOffer('latte', { availability: 'Discontinued' });
    await db.insert(catalogItem).values({
      id: 'brunch',
      catalogSectionId: 'mains',
      name: { 'zh-TW': 'brunch' },
      suggestedPrice: '300',
    });
    await db.insert(menuItem).values({
      id: 'brunch-listing',
      menuId: 'menu',
      catalogItemId: 'brunch',
    });
    await db.insert(catalogItemComboGroup).values({
      id: 'brunch-group',
      catalogItemId: 'brunch',
      displayName: {},
    });
    await db.insert(catalogItemAddOn).values({
      id: 'americano-mains',
      catalogItemId: 'americano',
      addOnCatalogSectionId: 'mains',
    });

    const [mains, drinks] = (await itemOf('combo')).comboGroups;
    expect(
      mains.menuItems.map(({ id, offers }) => [id, offers[0].availability]),
    ).toEqual([
      ['pasta-listing', 'SoldOut'],
      ['steak-listing', 'InStock'],
    ]);
    expect(drinks.menuItems.map(({ id }) => id)).toEqual([
      'americano-listing',
      'mocha-listing',
    ]);
    expect((await itemOf('pasta')).offers[0].availability).toBe('InStock');
    expect(
      (await itemOf('americano')).addOns[0].menuItems.map(({ id }) => id),
    ).toEqual(['pasta-listing', 'steak-listing']);
  });

  it('加購價只在比單買便宜時回傳，經品項與分類都能加購時取較低的', async () => {
    await db.insert(catalogItemAddOn).values([
      {
        id: 'pasta-drinks',
        catalogItemId: 'pasta',
        addOnCatalogSectionId: 'drinks',
        price: '95',
      },
      {
        id: 'pasta-mocha',
        catalogItemId: 'pasta',
        addOnCatalogItemId: 'mocha',
        price: '110',
        sortOrder: 1,
      },
      {
        id: 'steak-latte',
        catalogItemId: 'steak',
        addOnCatalogItemId: 'latte',
      },
    ]);
    const addOnPricesOf = async (id: string) =>
      (await itemOf(id)).addOns.map(({ menuItems }) =>
        menuItems.map(({ addOnPrice, id: menuItemId }) => [
          menuItemId,
          addOnPrice,
        ]),
      );

    expect(await addOnPricesOf('pasta')).toEqual([
      [
        ['americano-listing', null],
        ['latte-listing', '95.00'],
        ['mocha-listing', '95.00'],
      ],
      [['mocha-listing', '95.00']],
    ]);
    expect(await addOnPricesOf('steak')).toEqual([[['latte-listing', null]]]);

    await setOffer('latte', { price: '120', priceSpecification: PROMO });
    expect((await addOnPricesOf('pasta'))[0][1]).toEqual([
      'latte-listing',
      null,
    ]);
  });
});
