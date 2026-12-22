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
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { menu, menuItem, offer } from '../db/schema/menus.js';
import { order, orderItem } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import { PublicMenusService } from '../menus/menus-public.service.js';

import type {
  CreateOrderItemAddOnDto,
  CreateOrderItemDto,
} from './dto/create-order.dto.js';
import { FrequentItemsService } from './frequent-items.service.js';
import type { MenuItemSalesService } from './menu-item-sales.service.js';
import { OrderPricingService } from './order-pricing.service.js';

const ORG = 'org';
const PROMO = {
  price: '80',
  validFrom: '2026-01-01',
  validThrough: '2099-12-31',
};

const CATALOG = [
  ['combo', 'combos', '100'],
  ['brunch', 'mains', '300'],
  ['pasta', 'mains', '220'],
  ['americano', 'coffee', '90'],
  ['latte', 'coffee', '120'],
  ['mocha', 'coffee', '140'],
] as const;

const choice = (
  comboGroupId: string | null,
  id: string,
  modifierIds: string[] = [],
): CreateOrderItemAddOnDto => ({
  ...(comboGroupId && { comboGroupId }),
  menuItemId: `${id}-listing`,
  modifiers: modifierIds.length ? { extras: modifierIds } : {},
});
const line = (
  id: string,
  ...addOns: CreateOrderItemAddOnDto[]
): CreateOrderItemDto => ({
  addOns,
  menuItemId: `${id}-listing`,
  modifiers: {},
  quantity: 1,
});
const pasta = choice('main', 'pasta');

describe('下單的套餐與加購價', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let pricing: OrderPricingService;
  let menus: PublicMenusService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    pricing = new OrderPricingService(db as unknown as DrizzleDB);
    menus = new PublicMenusService(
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
    await client.query(
      `insert into "user" (id, name, email, first_name) values ('me', 'me', 'me@example.com', 'me')`,
    );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } });
  });

  beforeEach(async () => {
    await db.insert(catalogSection).values(
      ['combos', 'mains', 'drinks', 'coffee'].map((id) => ({
        id,
        name: { 'zh-TW': id },
        parentCatalogSectionId: id === 'coffee' ? 'drinks' : null,
      })),
    );
    await db.insert(catalogItem).values(
      CATALOG.map(([id, catalogSectionId, suggestedPrice]) => ({
        id,
        catalogSectionId,
        name: { 'zh-TW': id },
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
    await db
      .insert(catalogModifierGroup)
      .values({ id: 'extras', displayName: { 'zh-TW': '加料' } });
    await db.insert(catalogModifier).values([
      {
        id: 'large',
        catalogModifierGroupId: 'extras',
        displayName: { 'zh-TW': '大杯' },
        priceAdjustment: '20',
      },
      {
        id: 'own-cup',
        catalogModifierGroupId: 'extras',
        customerProvidedCup: true,
        displayName: { 'zh-TW': '自備杯' },
      },
    ]);
    await db.insert(catalogItemModifierGroup).values(
      ['americano', 'latte'].map((catalogItemId) => ({
        id: `${catalogItemId}-extras`,
        catalogItemId,
        catalogModifierGroupId: 'extras',
      })),
    );
    await db.insert(catalogItemComboGroup).values([
      {
        id: 'main',
        catalogItemId: 'combo',
        displayName: { 'zh-TW': '主餐' },
      },
      {
        id: 'drink',
        catalogItemId: 'combo',
        displayName: { 'zh-TW': '飲品' },
        includedPrice: '90',
        sortOrder: 1,
      },
      {
        id: 'second-drink',
        catalogItemId: 'combo',
        displayName: { 'zh-TW': '第二杯' },
        includedPrice: '100',
        minSelectionCount: 0,
        sortOrder: 2,
      },
      {
        id: 'brunch-main',
        catalogItemId: 'brunch',
        displayName: {},
        minSelectionCount: 0,
      },
    ]);
    await db.insert(catalogItemComboChoice).values([
      {
        id: 'mains-choice',
        catalogItemComboGroupId: 'main',
        choiceCatalogSectionId: 'mains',
      },
      {
        id: 'coffee-choice',
        catalogItemComboGroupId: 'drink',
        choiceCatalogSectionId: 'coffee',
      },
      {
        id: 'mocha-choice',
        catalogItemComboGroupId: 'drink',
        choiceCatalogItemId: 'mocha',
        priceAdjustment: '35',
        sortOrder: 1,
      },
      {
        id: 'second-coffee-choice',
        catalogItemComboGroupId: 'second-drink',
        choiceCatalogSectionId: 'coffee',
      },
    ]);
  });

  afterEach(async () => {
    await db.delete(orderItem);
    await db.delete(order);
    await db.delete(menuItem);
    await db.delete(catalogItem);
    await db.delete(catalogModifierGroup);
    await db.delete(catalogSection);
  });

  afterAll(async () => {
    await client.close();
  });

  const resolve = async (item: CreateOrderItemDto) =>
    (await pricing.resolveOrderItems(ORG, [item], 'pickup'))[0];
  const codeOf = (item: CreateOrderItemDto) =>
    resolve(item).then(
      () => null,
      (error: { getResponse: () => { code: string } }) =>
        error.getResponse().code,
    );
  const setOffer = (id: string, values: Partial<typeof offer.$inferInsert>) =>
    db
      .update(offer)
      .set(values)
      .where(eq(offer.id, `${id}-offer`));
  const setGroup = (
    id: string,
    values: Partial<typeof catalogItemComboGroup.$inferInsert>,
  ) =>
    db
      .update(catalogItemComboGroup)
      .set(values)
      .where(eq(catalogItemComboGroup.id, id));

  it('沒設已含金額不加價、超過已含金額補差額、指定的加價優先於分類', async () => {
    const latte = await resolve(line('combo', pasta, choice('drink', 'latte')));
    expect(latte.unitPrice).toBe('130.00');
    expect(latte.addOns).toMatchObject([
      {
        comboGroupId: 'main',
        comboGroupName: '主餐',
        listPrice: '220.00',
        unitPrice: '0.00',
      },
      {
        comboGroupId: 'drink',
        comboGroupName: '飲品',
        listPrice: '120.00',
        unitPrice: '30.00',
      },
    ]);

    const mocha = await resolve(line('combo', pasta, choice('drink', 'mocha')));
    expect(mocha.unitPrice).toBe('135.00');
  });

  it('差額照本店單點價算，不套用選項自己的促銷', async () => {
    await setOffer('latte', { price: '130', priceSpecification: PROMO });

    const item = await resolve(line('combo', pasta, choice('drink', 'latte')));

    expect(item.addOns[1]).toMatchObject({
      listPrice: '130.00',
      unitPrice: '40.00',
    });
  });

  it('下單、試算與點餐菜單的加價一致', async () => {
    await setOffer('americano', { price: '95', priceSpecification: PROMO });
    const orderMenu = await menus.findOrderMenu(ORG, 'zh-TW');
    const { comboGroups } = orderMenu!.sections
      .flatMap(({ menuItems }) => menuItems)
      .find(({ id }) => id === 'combo-listing')!;
    const drinks = comboGroups.find(({ id }) => id === 'drink')!.menuItems;
    expect(drinks).toHaveLength(3);

    for (const { id, surcharge } of drinks) {
      const item = line('combo', pasta, {
        comboGroupId: 'drink',
        menuItemId: id,
        modifiers: {},
      });
      const ordered = await resolve(item);
      const quote = await pricing.quoteOrderItems(ORG, [item], 'pickup');

      expect(ordered.addOns[1].unitPrice).toBe(surcharge);
      expect(ordered.unitPrice).toBe((100 + Number(surcharge)).toFixed(2));
      expect(quote.items[0].unitPrice).toBe(ordered.unitPrice);
    }
  });

  it('必選群組沒選滿或超過上限時拒絕，選填群組可以不選', async () => {
    expect(await codeOf(line('combo'))).toBe('menuItemOptionsInvalid');
    expect(await codeOf(line('combo', pasta))).toBe('menuItemOptionsInvalid');
    expect(
      await codeOf(
        line(
          'combo',
          pasta,
          choice('drink', 'latte'),
          choice('drink', 'mocha'),
        ),
      ),
    ).toBe('menuItemOptionsInvalid');

    await setGroup('drink', { maxSelectionCount: 2 });
    expect(
      await codeOf(
        line(
          'combo',
          pasta,
          choice('drink', 'latte'),
          choice('drink', 'mocha'),
        ),
      ),
    ).toBeNull();
  });

  it.each([
    ['品項不在群組裡', choice('drink', 'pasta')],
    ['群組不存在', choice('gone', 'latte')],
    ['群組屬於別的套餐', choice('brunch-main', 'latte')],
    ['沒帶群組又不是加購', choice(null, 'latte')],
  ])('%s時拒絕', async (_name, addOn) => {
    expect(
      await codeOf(line('combo', pasta, choice('drink', 'latte'), addOn)),
    ).toBe('menuItemOptionsInvalid');
  });

  it('套餐不能當選項或加購', async () => {
    await db.insert(catalogItemAddOn).values({
      id: 'americano-mains',
      catalogItemId: 'americano',
      addOnCatalogSectionId: 'mains',
    });

    expect(
      await codeOf(
        line('combo', choice('main', 'brunch'), choice('drink', 'latte')),
      ),
    ).toBe('menuItemOptionsInvalid');
    expect(await codeOf(line('americano', choice(null, 'brunch')))).toBe(
      'menuItemOptionsInvalid',
    );
    expect(await codeOf(line('americano', choice(null, 'pasta')))).toBeNull();
  });

  it('沒有單點價或售完的品項不能選', async () => {
    await db
      .update(catalogItem)
      .set({ suggestedPrice: null, priceSpecification: PROMO })
      .where(eq(catalogItem.id, 'latte'));
    await setOffer('mocha', { availability: 'SoldOut' });

    for (const id of ['latte', 'mocha'])
      expect(await codeOf(line('combo', pasta, choice('drink', id)))).toBe(
        'menuItemUnavailable',
      );
  });

  it('同一品項可以在兩個群組各選一次，各照群組計價，限購算兩份', async () => {
    const twoLattes = line(
      'combo',
      pasta,
      choice('drink', 'latte'),
      choice('second-drink', 'latte'),
    );

    const item = await resolve(twoLattes);
    expect(item.addOns.map(({ unitPrice }) => unitPrice)).toEqual([
      '0.00',
      '30.00',
      '20.00',
    ]);
    expect(item.unitPrice).toBe('150.00');

    await setOffer('latte', {
      dailyLimit: 5,
      eligibleQuantity: { maxValue: 1 },
    });
    expect(await codeOf(twoLattes)).toBe('eligibleQuantityExceeded');
  });

  it('套餐內的客製照單點加價，收進該項的實收金額', async () => {
    const item = await resolve(
      line('combo', pasta, choice('drink', 'latte', ['large', 'own-cup'])),
    );

    expect(item.addOns[1]).toMatchObject({
      unitPrice: '45.00',
      modifiers: [{ priceAdjustment: '20.00' }, { priceAdjustment: '-5.00' }],
    });
    expect(item.unitPrice).toBe('145.00');
  });

  it('加價 0 元的飲品自備杯也折 5 元，整行不會低於 0', async () => {
    const ownCup = line(
      'combo',
      pasta,
      choice('drink', 'americano', ['own-cup']),
    );

    const item = await resolve(ownCup);
    expect(item.addOns[1].unitPrice).toBe('-5.00');
    expect(item.unitPrice).toBe('95.00');

    await setOffer('combo', { price: '0' });
    expect((await resolve(ownCup)).unitPrice).toBe('0.00');
  });

  it('記下套餐選項的分類給優惠券用，加購不算', async () => {
    await db.insert(catalogItemAddOn).values(
      ['combo', 'pasta'].map((catalogItemId) => ({
        id: `${catalogItemId}-pasta`,
        catalogItemId,
        addOnCatalogSectionId: 'coffee',
      })),
    );

    expect(
      await resolve(line('combo', pasta, choice('drink', 'latte'))),
    ).toMatchObject({
      comboMenuSectionIds: ['mains', 'coffee', 'drinks'],
      menuSectionIds: ['combos'],
    });
    expect(
      (await resolve(line('pasta', choice(null, 'latte')))).comboMenuSectionIds,
    ).toEqual([]);
  });

  it('加購價與促銷價取較便宜的，和點餐菜單一致；快照不帶套餐欄位', async () => {
    await db.insert(catalogItemAddOn).values({
      id: 'pasta-coffee',
      catalogItemId: 'pasta',
      addOnCatalogSectionId: 'coffee',
      price: '95',
    });
    await setOffer('mocha', { price: '140', priceSpecification: PROMO });

    const priceOf = async (id: string) => {
      const item = await resolve(line('pasta', choice(null, id)));
      expect(Object.keys(item.addOns[0])).not.toContain('comboGroupId');
      expect(Number(item.unitPrice)).toBe(
        220 + Number(item.addOns[0].unitPrice),
      );
      return Number(item.addOns[0].unitPrice);
    };
    expect(await priceOf('latte')).toBe(95);
    expect(await priceOf('americano')).toBe(90);
    expect(await priceOf('mocha')).toBe(80);

    const orderMenu = await menus.findOrderMenu(ORG, 'zh-TW');
    const [addOn] = orderMenu!.sections
      .flatMap(({ menuItems }) => menuItems)
      .find(({ id }) => id === 'pasta-listing')!.addOns;
    expect(
      Object.fromEntries(
        addOn.menuItems.map(({ addOnPrice, id }) => [id, addOnPrice]),
      ),
    ).toEqual({
      'americano-listing': null,
      'latte-listing': '95.00',
      'mocha-listing': null,
    });
  });

  it('加購的單價不含客製，整行才加上客製', async () => {
    await db.insert(catalogItemAddOn).values({
      id: 'pasta-latte',
      catalogItemId: 'pasta',
      addOnCatalogItemId: 'latte',
    });

    const item = await resolve(line('pasta', choice(null, 'latte', ['large'])));

    expect(item.addOns[0].unitPrice).toBe('120.00');
    expect(item.unitPrice).toBe('360.00');
  });

  describe('再訂一次', () => {
    const reconcile = async (item: CreateOrderItemDto) =>
      (await pricing.reconcileCustomizations(ORG, [item], 'pickup'))[0];
    const idsOf = ({ addOns }: Pick<CreateOrderItemDto, 'addOns'>) =>
      addOns.map(({ comboGroupId, menuItemId }) => [comboGroupId, menuItemId]);

    it('常點品項從訂單快照帶回每個群組的選擇，可以直接再下單', async () => {
      const { id: _id, ...ordered } = await resolve(
        line(
          'combo',
          pasta,
          choice('drink', 'latte', ['large']),
          choice('second-drink', 'latte'),
        ),
      );
      for (const id of ['first', 'second']) {
        await db.insert(order).values({
          id,
          customer: { name: 'me' },
          mode: 'pickup',
          orderNumber: id,
          orderStatus: 'OrderDelivered',
          paymentMethod: 'Credit',
          sellerId: ORG,
          subtotal: '170',
          userId: 'me',
        });
        await db.insert(orderItem).values({ ...ordered, id, orderId: id });
      }

      const [frequent] = await new FrequentItemsService(
        db as unknown as DrizzleDB,
        pricing,
      ).findForUser('me', { organizationSlug: 'biru', mode: 'pickup' });

      expect(frequent.customizationChanged).toBe(false);
      expect(idsOf(frequent)).toEqual([
        ['main', 'pasta-listing'],
        ['drink', 'latte-listing'],
        ['second-drink', 'latte-listing'],
      ]);
      expect((await resolve(line('combo', ...frequent.addOns))).unitPrice).toBe(
        ordered.unitPrice,
      );
    });

    it('選項不再屬於群組或必選群組沒選滿時標記客製已變更', async () => {
      const latte = choice('drink', 'latte');
      expect(await reconcile(line('combo', pasta))).toMatchObject({
        customizationChanged: true,
      });

      const gone = await reconcile(
        line('combo', pasta, latte, choice('gone', 'latte')),
      );
      expect(gone.customizationChanged).toBe(true);
      expect(idsOf(gone)).toEqual([
        ['main', 'pasta-listing'],
        ['drink', 'latte-listing'],
      ]);
    });

    it('群組的上限調低後超過時，清掉該群組重選', async () => {
      const reconciled = await reconcile(
        line(
          'combo',
          pasta,
          choice('drink', 'latte'),
          choice('drink', 'mocha'),
        ),
      );

      expect(reconciled.customizationChanged).toBe(true);
      expect(idsOf(reconciled)).toEqual([['main', 'pasta-listing']]);
    });
  });
});
