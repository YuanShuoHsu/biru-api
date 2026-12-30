import type { PGlite } from '@electric-sql/pglite';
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
import { promotion } from '../db/schema/promotions.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { CreateOrderItemDto } from '../orders/dto/create-order.dto.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import { PublicMenusService } from '../menus/menus-public.service.js';
import type { MenuItemSalesService } from '../orders/menu-item-sales.service.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';

import { promotedPrice } from './item-promotion.js';

const ORG = 'org';
const MEMBER = 'me';
// 2026-12-24 是星期四
const OFF_PEAK = new Date('2026-12-24T15:00:00+08:00');
const PEAK = new Date('2026-12-24T18:00:00+08:00');

const CATALOG = [
  ['latte', 'coffee', '120'],
  ['cake', 'dessert', '90'],
  ['set', 'sets', '200'],
] as const;

const line = (
  id: string,
  overrides: Partial<CreateOrderItemDto> = {},
): CreateOrderItemDto => ({
  addOns: [],
  menuItemId: `${id}-listing`,
  modifiers: {},
  quantity: 1,
  ...overrides,
});

describe('promotedPrice', () => {
  it.each([
    ['percentage', '10', 120, 108],
    ['percentage', '10', 65, 58],
    ['percentage', '100', 65, 0],
    ['fixed', '20', 120, 100],
    ['fixed', '200', 120, 0],
  ] as const)(
    '%s %s：%d 元變 %d 元',
    (discountType, discountValue, from, to) => {
      expect(promotedPrice({ discountType, discountValue }, from)).toBe(to);
    },
  );
});

describe('下單時自動套用促銷', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let pricing: OrderPricingService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    pricing = new OrderPricingService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${ORG}', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name) values ('${MEMBER}', 'me', 'me@example.com', 'me');`,
    );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } });
    await db.insert(catalogSection).values(
      ['drinks', 'coffee', 'dessert', 'sets'].map((id) => ({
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
    await db.insert(catalogModifierGroup).values({
      id: 'extras',
      displayName: { 'zh-TW': '加料' },
      maxSelectionCount: null,
    });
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
    await db.insert(catalogItemModifierGroup).values({
      id: 'latte-extras',
      catalogItemId: 'latte',
      catalogModifierGroupId: 'extras',
    });
    await db.insert(catalogItemAddOn).values({
      id: 'latte-cake',
      catalogItemId: 'latte',
      addOnCatalogItemId: 'cake',
      price: '80',
    });
    await db.insert(catalogItemComboGroup).values({
      id: 'set-drink',
      catalogItemId: 'set',
      displayName: { 'zh-TW': '飲品' },
      includedPrice: '100',
    });
    await db.insert(catalogItemComboChoice).values({
      id: 'set-latte',
      catalogItemComboGroupId: 'set-drink',
      choiceCatalogItemId: 'latte',
    });
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: OFF_PEAK, toFake: ['Date'] });
    await db.insert(offer).values(
      CATALOG.map(([id]) => ({
        id: `${id}-offer`,
        menuItemId: `${id}-listing`,
        availability: 'InStock' as const,
      })),
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.delete(promotion);
    await db.delete(offer);
  });

  afterAll(async () => {
    await client.close();
  });

  const promote = (
    id: string,
    values: Partial<typeof promotion.$inferInsert> = {},
  ) =>
    db.insert(promotion).values({
      id,
      name: { 'zh-TW': id },
      catalogItemIds: ['latte'],
      catalogSectionIds: [],
      discountType: 'percentage',
      discountValue: '10',
      ...values,
    });
  const resolve = async (
    item: CreateOrderItemDto = line('latte'),
    {
      at = null,
      userId = null,
    }: { at?: Date | null; userId?: string | null } = {},
  ) => {
    const [resolved] = await pricing.resolveOrderItems(
      ORG,
      [item],
      'pickup',
      at,
      userId,
    );
    return resolved;
  };

  it('沒有促銷時照原價，不留快照', async () => {
    await expect(resolve()).resolves.toMatchObject({
      promotions: [],
      unitPrice: '120.00',
    });
  });

  it('定額促銷只套用到同幣別的門市，百分比不受影響', async () => {
    await promote('yen-off', {
      discountCurrency: 'JPY',
      discountType: 'fixed',
      discountValue: '30',
    });
    await expect(resolve()).resolves.toMatchObject({
      promotions: [],
      unitPrice: '120.00',
    });

    await promote('tenth-off', { discountCurrency: 'JPY' });
    await expect(resolve()).resolves.toMatchObject({ unitPrice: '108.00' });
  });

  it('多個促銷只套對客人最划算的一個', async () => {
    await promote('tenth-off');
    await promote('twenty-off', { discountType: 'fixed', discountValue: '20' });

    await expect(resolve()).resolves.toMatchObject({
      promotions: [
        {
          discount: '20.00',
          menuItemId: 'latte-listing',
          promotionId: 'twenty-off',
          promotionName: 'twenty-off',
        },
      ],
      unitPrice: '100.00',
    });
  });

  it('會員限定的只給登入的會員，報價與下單一致', async () => {
    await promote('members', { isMemberOnly: true });

    await expect(resolve()).resolves.toMatchObject({ unitPrice: '120.00' });
    await expect(
      resolve(line('latte'), { userId: MEMBER }),
    ).resolves.toMatchObject({ unitPrice: '108.00' });

    const quoteOf = (...args: [string | null, { isMember?: boolean }?]) =>
      pricing.quoteOrderItems(ORG, [line('latte')], 'pickup', ...args);
    await expect(quoteOf(null)).resolves.toMatchObject({
      items: [{ promotions: [] }],
      total: '120.00',
    });
    await expect(quoteOf(MEMBER)).resolves.toMatchObject({
      items: [{ promotions: [{ discount: '12.00', promotionId: 'members' }] }],
      total: '108.00',
    });
    await expect(quoteOf(null, { isMember: true })).resolves.toMatchObject({
      total: '108.00',
    });
  });

  it('時段看下單時間，不看預約的取餐時間', async () => {
    await promote('off-peak', { availableHours: 'Mo-Fr 14:00-17:00' });

    await expect(resolve(line('latte'), { at: PEAK })).resolves.toMatchObject({
      unitPrice: '108.00',
    });

    vi.setSystemTime(PEAK);
    await expect(
      resolve(line('latte'), { at: OFF_PEAK }),
    ).resolves.toMatchObject({ unitPrice: '120.00' });
  });

  it.each<[string, Partial<typeof promotion.$inferInsert>]>([
    ['停用', { isActive: false }],
    ['其他門市', { applicableOrganizationIds: ['other'] }],
    ['還沒開始', { validFrom: new Date(OFF_PEAK.getTime() + 1000) }],
    ['已經結束', { validThrough: new Date(OFF_PEAK.getTime() - 1000) }],
    ['別的品項', { catalogItemIds: ['cake'] }],
    ['別的分類', { catalogItemIds: [], catalogSectionIds: ['dessert'] }],
  ])('不套用：%s', async (_, values) => {
    await promote('skipped', values);

    await expect(resolve()).resolves.toMatchObject({ unitPrice: '120.00' });
  });

  it('菜單列出啟用中的促銷價，含還沒開始、不在時段內與限會員的', async () => {
    const menus = new PublicMenusService(
      db as unknown as DrizzleDB,
      {
        getSalesByMenuItemId: () => Promise.resolve(new Map()),
      } as unknown as MenuItemSalesService,
      { resetDailyLimits: vi.fn() } as unknown as MenuStockService,
    );
    await promote('off-peak', {
      availableHours: 'Mo-Fr 14:00-17:00',
      catalogItemIds: [],
      catalogSectionIds: ['drinks'],
      isMemberOnly: true,
    });
    await promote('later', {
      discountType: 'fixed',
      discountValue: '20',
      validFrom: new Date('2027-01-01T00:00:00+08:00'),
    });
    await promote('ended', { validThrough: new Date('2026-12-01') });
    await promote('disabled', { isActive: false });
    await promote('elsewhere', { applicableOrganizationIds: ['other'] });
    await promote('no-saving', { discountValue: '0.1' });
    vi.setSystemTime(PEAK);

    const orderMenu = await menus.findOrderMenu(ORG, 'zh-TW');
    const offerOf = (id: string) =>
      orderMenu?.sections
        .flatMap(({ menuItems }) => menuItems)
        .find((item) => item.id === `${id}-listing`)?.offers[0];

    expect(offerOf('latte')).toMatchObject({
      price: '120',
      promotions: [
        { id: 'later', isMemberOnly: false, price: '100.00' },
        {
          availableHours: 'Mo-Fr 14:00-17:00',
          id: 'off-peak',
          isMemberOnly: true,
          name: 'off-peak',
          price: '108.00',
        },
      ],
    });
    expect(offerOf('cake')?.promotions).toEqual([]);
  });

  it('分類的促銷含下層分類', async () => {
    await promote('drinks', {
      catalogItemIds: [],
      catalogSectionIds: ['drinks'],
    });

    await expect(resolve()).resolves.toMatchObject({ unitPrice: '108.00' });
  });

  it('以門市價折', async () => {
    await promote('tenth-off');
    await db.update(offer).set({ price: '110' });
    await expect(resolve()).resolves.toMatchObject({ unitPrice: '99.00' });
  });

  it('只折品項價，客製加價照收，自備杯再折 5 元', async () => {
    await promote('tenth-off');

    await expect(
      resolve(line('latte', { modifiers: { extras: ['large', 'own-cup'] } })),
    ).resolves.toMatchObject({ unitPrice: '123.00' });
  });

  it('加購和加購價取低的，各自留快照', async () => {
    const withCake = line('latte', {
      addOns: [{ menuItemId: 'cake-listing', modifiers: {} }],
    });
    await promote('cake-tenth-off', { catalogItemIds: ['cake'] });
    await expect(resolve(withCake)).resolves.toMatchObject({
      promotions: [],
      unitPrice: '200.00',
    });

    await promote('cake-third-off', {
      catalogItemIds: ['cake', 'latte'],
      discountValue: '30',
    });
    await expect(resolve(withCake)).resolves.toMatchObject({
      addOns: [{ unitPrice: '63.00' }],
      promotions: [
        { discount: '36.00', menuItemId: 'latte-listing' },
        { discount: '17.00', menuItemId: 'cake-listing' },
      ],
      unitPrice: '147.00',
    });
  });

  it('套餐只折套餐本身，選項的加價照單點價算', async () => {
    await promote('everything', { catalogItemIds: ['set', 'latte'] });

    await expect(
      resolve(
        line('set', {
          addOns: [
            {
              comboGroupId: 'set-drink',
              menuItemId: 'latte-listing',
              modifiers: {},
            },
          ],
        }),
      ),
    ).resolves.toMatchObject({
      promotions: [{ discount: '20.00', menuItemId: 'set-listing' }],
      unitPrice: '200.00',
    });
  });

  it('用預購券的份不套，其餘的份照套', async () => {
    await promote('tenth-off');

    const resolved = await pricing.resolveOrderItems(
      ORG,
      [line('latte', { prepaidQuantity: 1, quantity: 2 })],
      'pickup',
    );
    expect(resolved).toMatchObject([
      { prepaidUnitPrice: '120.00', promotions: [], unitPrice: '0.00' },
      { prepaidUnitPrice: null, unitPrice: '108.00' },
    ]);
  });
});
