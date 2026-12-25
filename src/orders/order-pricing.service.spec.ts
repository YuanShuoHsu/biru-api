import { BadRequestException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { I18nContext } from 'nestjs-i18n';

import {
  catalogItemExcludedModifier,
  catalogModifierRule,
  catalogSection,
} from '../db/schema/catalog.js';
import {
  menuSection,
  modifier,
  type PriceSpecification,
} from '../db/schema/menus.js';
import type { OrderMode } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { CreateOrderItemDto } from './dto/create-order.dto.js';
import { OrderPricingService } from './order-pricing.service.js';

const MENU_ID = 'menu';

const menuItemOf = (id: string, name: string) => ({
  id,
  availableModes: ['counter'],
  fixedSweetnessLevel: null,
  menuId: MENU_ID,
  menuSection: null,
  menuSectionId: null,
  name: { 'zh-TW': name },
  servingTemperatures: [],
  sweetness: 'Fixed',
});

const latte = menuItemOf('latte', '拿鐵');
const cookie = menuItemOf('cookie', '餅乾');

const cartItemOf = (
  overrides: Partial<CreateOrderItemDto> = {},
): CreateOrderItemDto => ({
  addOns: [],
  menuItemId: latte.id,
  modifiers: {},
  quantity: 1,
  ...overrides,
});

type ModifierFixture = {
  id?: string;
  availability?: string;
  availableModes?: string[];
  catalogModifier?: {
    cupSeal?: string | null;
    cupSize?: string | null;
    customerProvidedCup?: boolean | null;
    servingTemperatures?: string[] | null;
  } | null;
  displayName?: Record<string, string>;
  eligibleQuantity?: { maxValue: number } | null;
  modifierGroupId?: string;
  priceAdjustment?: string | null;
};

type GroupFixture = {
  menuItemId: string;
  modifierGroup: {
    id: string;
    displayName?: Record<string, string>;
    maxSelectionCount: number | null;
    minSelectionCount: number;
    modifiers: ModifierFixture[];
  };
};

const EPOCH = new Date(0);

// 測試資料沿用門市模型的寫法，這裡換成目錄模型的查詢結果：
// 目錄品項 id 預設與上架列相同，客製選項的 id 就是目錄 id
const createService = (
  menuItems: object[],
  menuSections: { id: string; parentSectionId: string | null }[] = [],
  priceSpecification: PriceSpecification | null = null,
  itemModifierGroups: object[] = [],
  modifiers: object[] = [],
  menuItemAddOns: object[] = [],
  findTakeawayPackaging = vi.fn().mockResolvedValue(undefined),
  {
    eligibleQuantityOf = {},
    excludedModifiers = [],
    execute = vi.fn(),
    hiddenSectionIds = [],
    modifierRules = [],
    offerPriceOf = {},
  }: {
    eligibleQuantityOf?: Record<string, { maxValue: number }>;
    excludedModifiers?: { menuItemId: string; catalogModifierId: string }[];
    hiddenSectionIds?: string[];
    offerPriceOf?: Record<string, string | null>;
    modifierRules?: {
      catalogModifierId: string;
      otherCatalogModifierId: string;
      kind: 'requires' | 'excludes';
    }[];
    execute?: ReturnType<typeof vi.fn>;
  } = {},
) => {
  const items = menuItems as {
    id: string;
    availableModes: string[];
    catalogItemId?: string;
    menuSectionId?: string | null;
  }[];
  const catalogIdOf = (menuItemId: string | null | undefined) =>
    menuItemId
      ? (items.find(({ id }) => id === menuItemId)?.catalogItemId ?? menuItemId)
      : null;
  const fullModifiers = modifiers as ModifierFixture[];
  const catalogModifierOf = (
    mod: ModifierFixture,
    groupId: string,
    index: number,
  ) => {
    const full = { ...mod, ...fullModifiers.find(({ id }) => id === mod.id) };
    return {
      id: full.id ?? `${groupId}-${index}`,
      catalogModifierGroupId: groupId,
      displayName: full.displayName ?? { 'zh-TW': full.id ?? groupId },
      priceAdjustment: full.priceAdjustment ?? null,
      cupSeal: full.catalogModifier?.cupSeal ?? null,
      cupSize: full.catalogModifier?.cupSize ?? null,
      customerProvidedCup: full.catalogModifier?.customerProvidedCup ?? false,
      servingTemperatures: full.catalogModifier?.servingTemperatures ?? null,
      image: null,
      sortOrder: index,
      createdAt: EPOCH,
      updatedAt: EPOCH,
      override: {
        availability: full.availability ?? 'InStock',
        availableModes: full.availableModes ?? ['counter'],
        catalogModifierId: full.id ?? `${groupId}-${index}`,
        dailyLimit: null,
        eligibleQuantity: full.eligibleQuantity ?? null,
        inventoryLevel: null,
        priceAdjustment: full.priceAdjustment ?? null,
        updatedAt: EPOCH,
      },
    };
  };
  const groupRows = (itemModifierGroups as GroupFixture[]).map(
    ({ menuItemId, modifierGroup: group }) => {
      const listed = [
        ...group.modifiers,
        ...fullModifiers.filter(
          ({ id, modifierGroupId }) =>
            modifierGroupId === group.id &&
            !group.modifiers.some((mod) => mod.id === id),
        ),
      ];
      return {
        catalogItemId: catalogIdOf(menuItemId),
        catalogModifierGroup: {
          id: group.id,
          displayName: group.displayName ?? {
            'zh-TW':
              fullModifiers.find(
                ({ modifierGroupId }) => modifierGroupId === group.id,
              )?.displayName?.['zh-TW'] ?? group.id,
          },
          maxSelectionCount: group.maxSelectionCount,
          minSelectionCount: group.minSelectionCount,
          modifiers: listed.map((mod, index) =>
            catalogModifierOf(mod, group.id, index),
          ),
        },
      };
    },
  );
  const overrides = groupRows.flatMap(({ catalogModifierGroup }) =>
    catalogModifierGroup.modifiers.map(({ override }) => override),
  );

  const rowsOf = (rows: unknown[]) =>
    Object.assign(Promise.resolve(rows), {
      groupBy: () => Promise.resolve([]),
      orderBy: () => Promise.resolve(rows),
    });
  const selectRows = new Map<unknown, unknown[]>([
    [catalogModifierRule, modifierRules],
    [
      catalogItemExcludedModifier,
      excludedModifiers.map(({ menuItemId, catalogModifierId }) => ({
        catalogItemId: catalogIdOf(menuItemId),
        catalogModifierId,
      })),
    ],
    [
      catalogSection,
      menuSections.map(({ id, parentSectionId }) => ({
        id,
        parentCatalogSectionId: parentSectionId,
      })),
    ],
    [modifier, overrides],
    [
      menuSection,
      hiddenSectionIds.map((catalogSectionId) => ({ catalogSectionId })),
    ],
  ]);
  const db = {
    execute,
    select: () => ({
      from: (table: unknown) => ({
        where: () => rowsOf(selectRows.get(table) ?? []),
        innerJoin: () => ({ where: () => rowsOf([]) }),
      }),
    }),
    query: {
      menu: {
        findFirst: vi.fn().mockResolvedValue({
          id: MENU_ID,
          organization: { currency: 'TWD' },
        }),
      },
      menuItem: {
        findMany: vi.fn().mockResolvedValue(
          items.map(({ id, availableModes }) => ({
            id,
            availableModes,
            catalogItemId: catalogIdOf(id),
          })),
        ),
      },
      catalogItem: {
        findMany: vi.fn().mockResolvedValue(
          items.map(({ menuSectionId, ...item }) => ({
            discontinued: false,
            suggestedPrice: null,
            priceSpecification: null,
            ...item,
            id: catalogIdOf(item.id),
            catalogSectionId: menuSectionId ?? null,
          })),
        ),
      },
      catalogItemModifierGroup: {
        findMany: vi.fn().mockResolvedValue(groupRows),
      },
      catalogItemAddOn: {
        findMany: vi.fn().mockResolvedValue(
          (
            menuItemAddOns as {
              menuItemId: string;
              addOnMenuItemId?: string | null;
              addOnMenuSectionId?: string | null;
            }[]
          ).map(({ menuItemId, addOnMenuItemId, addOnMenuSectionId }) => ({
            price: null,
            catalogItemId: catalogIdOf(menuItemId),
            addOnCatalogItemId: catalogIdOf(addOnMenuItemId),
            addOnCatalogSectionId: addOnMenuSectionId ?? null,
          })),
        ),
      },
      catalogItemComboGroup: { findMany: vi.fn().mockResolvedValue([]) },
      promotion: { findMany: vi.fn().mockResolvedValue([]) },
      takeawayPackaging: { findFirst: findTakeawayPackaging },
      offer: {
        findMany: vi.fn().mockResolvedValue(
          items.map(({ id }) => ({
            availability: 'InStock',
            eligibleQuantity: eligibleQuantityOf[id] ?? null,
            menuItemId: id,
            price: id in offerPriceOf ? offerPriceOf[id] : '100.00',
            priceSpecification,
          })),
        ),
      },
    },
  };

  return new OrderPricingService(db as unknown as DrizzleDB);
};

beforeEach(() => {
  vi.spyOn(I18nContext, 'current').mockReturnValue({
    t: (
      key: string,
      options?: { args?: { name?: string; remaining?: number } },
    ) =>
      [key, options?.args?.name, options?.args?.remaining]
        .filter((part) => part !== undefined)
        .join(':'),
  } as unknown as I18nContext);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('OrderPricingService.resolveOrderItems', () => {
  it('購物車裡的品項已被店家刪除時提示菜單已更新', async () => {
    const service = createService([]);

    const result = service.resolveOrderItems('org', [cartItemOf()], 'counter');

    await expect(result).rejects.toBeInstanceOf(BadRequestException);
    await expect(result).rejects.toThrow('common.orders.menuChanged');
  });

  it('品項改成可調甜度後沒帶甜度，以品項名稱提示重新確認選項', async () => {
    const service = createService([{ ...latte, sweetness: 'Adjustable' }]);

    await expect(
      service.resolveOrderItems('org', [cartItemOf()], 'counter'),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');
  });

  it('加購品已不再搭配主品項時，以主品項名稱提示重新確認選項', async () => {
    const service = createService([latte, cookie]);

    await expect(
      service.resolveOrderItems(
        'org',
        [
          cartItemOf({
            addOns: [{ menuItemId: cookie.id, modifiers: {} }],
          }),
        ],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');
  });

  it('選項 id 不綁進查詢，送上大量 id 只會被擋成選項無效', async () => {
    const service = createService([latte]);
    const modifierIds = Array.from({ length: 70_000 }, (_, i) => `m${i}`);

    await expect(
      service.resolveOrderItems(
        'org',
        [cartItemOf({ modifiers: { milk: modifierIds } })],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');

    const { db } = service as unknown as {
      db: {
        query: {
          catalogItemModifierGroup: { findMany: ReturnType<typeof vi.fn> };
        };
      };
    };
    const [[{ where }]] = db.query.catalogItemModifierGroup.findMany.mock
      .calls as [[{ where: SQL }]];
    expect(new PgDialect().sqlToQuery(where).params.length).toBeLessThan(10);
  });

  it('品項的分類清單包含所有上層分類，讓最上層分類的優惠券也套得到', async () => {
    const service = createService(
      [{ ...latte, menuSectionId: 'oolong' }],
      [
        { id: 'drinks', parentSectionId: null },
        { id: 'tea', parentSectionId: 'drinks' },
        { id: 'oolong', parentSectionId: 'tea' },
      ],
    );

    const [item] = await service.resolveOrderItems(
      'org',
      [cartItemOf()],
      'counter',
    );

    expect(item.menuSectionIds).toEqual(['oolong', 'tea', 'drinks']);
  });

  describe('必選群組只在點餐模式有可選選項時要求選擇', () => {
    const dineInLatte = { ...latte, availableModes: ['counter', 'dineIn'] };
    const sealingGroupOf = (
      modifiers: { availability: string; availableModes: string[] }[],
    ) => [
      {
        menuItemId: latte.id,
        modifierGroup: {
          id: 'sealing',
          maxSelectionCount: 1,
          minSelectionCount: 1,
          modifiers,
        },
      },
    ];
    const takeoutOnly = {
      availability: 'InStock',
      availableModes: ['counter'],
    };

    it('選項都不在內用販售時，內用不必選', async () => {
      const service = createService(
        [dineInLatte],
        [],
        null,
        sealingGroupOf([takeoutOnly, takeoutOnly]),
      );

      const [item] = await service.resolveOrderItems(
        'org',
        [cartItemOf()],
        'dineIn',
      );

      expect(item.modifiers).toEqual([]);
    });

    it('有選項在該點餐模式販售時仍必須選擇', async () => {
      const service = createService(
        [dineInLatte],
        [],
        null,
        sealingGroupOf([takeoutOnly]),
      );

      await expect(
        service.resolveOrderItems('org', [cartItemOf()], 'counter'),
      ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');
    });

    it('已停售的選項不算在該點餐模式可選', async () => {
      const service = createService(
        [dineInLatte],
        [],
        null,
        sealingGroupOf([
          takeoutOnly,
          { availability: 'Discontinued', availableModes: ['dineIn'] },
        ]),
      );

      const [item] = await service.resolveOrderItems(
        'org',
        [cartItemOf()],
        'dineIn',
      );

      expect(item.modifiers).toEqual([]);
    });

    it('選項全部停售的必選群組仍擋下訂單', async () => {
      const service = createService(
        [dineInLatte],
        [],
        null,
        sealingGroupOf([{ availability: 'Discontinued', availableModes: [] }]),
      );

      await expect(
        service.resolveOrderItems('org', [cartItemOf()], 'dineIn'),
      ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');
    });
  });

  describe('促銷價依平台時區的日期判斷，起訖兩天都含整天', () => {
    const unitPriceAt = async (
      time: string,
      priceSpecification: PriceSpecification,
    ) => {
      vi.useFakeTimers({ now: new Date(time), toFake: ['Date'] });
      const service = createService([latte], [], priceSpecification);
      const [item] = await service.resolveOrderItems(
        'org',
        [cartItemOf()],
        'counter',
      );
      return item.unitPrice;
    };

    const june = {
      price: '80.00',
      validFrom: '2026-06-01',
      validThrough: '2026-06-30',
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ['2026-05-31T23:59:59+08:00', '100.00'],
      ['2026-06-01T00:00:00+08:00', '80.00'],
      ['2026-06-30T23:59:59+08:00', '80.00'],
      ['2026-07-01T00:00:00+08:00', '100.00'],
    ])('%s 的單價為 %s', async (time, unitPrice) => {
      expect(await unitPriceAt(time, june)).toBe(unitPrice);
    });

    it.each([
      ['2026-06-01T00:00:00+08:00', '80.00'],
      ['2026-06-01T23:59:59+08:00', '80.00'],
      ['2026-06-02T00:00:00+08:00', '100.00'],
    ])('單日促銷在 %s 的單價為 %s', async (time, unitPrice) => {
      expect(
        await unitPriceAt(time, {
          price: '80.00',
          validFrom: '2026-06-01',
          validThrough: '2026-06-01',
        }),
      ).toBe(unitPrice);
    });

    it('沒有結束日的促銷開始後一直有效', async () => {
      expect(
        await unitPriceAt('2030-01-01T12:00:00+08:00', {
          price: '80.00',
          validFrom: '2026-06-01',
        }),
      ).toBe('80.00');
    });

    it('沒有開始日的促銷到結束日當天都有效', async () => {
      expect(
        await unitPriceAt('2026-06-30T23:59:59+08:00', {
          price: '80.00',
          validThrough: '2026-06-30',
        }),
      ).toBe('80.00');
    });

    it('舊資料的日期時間取其平台時區日期', async () => {
      expect(
        await unitPriceAt('2026-06-30T23:00:00+08:00', {
          price: '80.00',
          validFrom: '2026-05-31T16:00:00Z',
          validThrough: '2026-06-30T00:00:00+08:00',
        }),
      ).toBe('80.00');
    });

    it('舊資料 UTC 時間跨到隔天時，以平台時區日期判斷起日', async () => {
      expect(
        await unitPriceAt('2026-05-31T23:00:00+08:00', {
          price: '80.00',
          validFrom: '2026-05-31T16:00:00Z',
        }),
      ).toBe('100.00');
    });

    it('舊資料 UTC 時間跨到隔天時，以平台時區日期判斷訖日', async () => {
      expect(
        await unitPriceAt('2026-06-01T12:00:00+08:00', {
          price: '80.00',
          validThrough: '2026-05-31T16:00:00Z',
        }),
      ).toBe('80.00');
    });

    it.each([
      '2026-W01',
      '20260601',
      '2026-06-01T00:00:00',
      '2026-06-01 00:00Z',
    ])('無法解析的日期 %s 不套用促銷價', async (validFrom) => {
      expect(
        await unitPriceAt('2026-06-15T12:00:00+08:00', {
          price: '80.00',
          validFrom,
        }),
      ).toBe('100.00');
    });
  });

  describe('自備環保杯每杯少 5 元，最低 0 元', () => {
    const cupGroupOf = (menuItemId: string, maxSelectionCount = 1) => ({
      menuItemId,
      modifierGroup: {
        id: 'sealing',
        maxSelectionCount,
        minSelectionCount: 0,
        modifiers: [],
      },
    });
    const modifierOf = (
      id: string,
      customerProvidedCup: boolean | null,
      priceAdjustment: string | null = null,
    ) => ({
      availability: 'InStock',
      availableModes: ['counter'],
      catalogModifier:
        customerProvidedCup === null ? null : { customerProvidedCup },
      displayName: { 'zh-TW': id },
      id,
      modifierGroup: { displayName: { 'zh-TW': '封口方式' }, menuId: MENU_ID },
      modifierGroupId: 'sealing',
      priceAdjustment,
    });
    const ownCup = modifierOf('own-cup', true);

    const resolve = async (
      cartItem: CreateOrderItemDto,
      {
        menuItems = [latte],
        modifiers = [ownCup],
        groups = [cupGroupOf(latte.id)],
        addOnLinks = [] as object[],
        price,
      }: {
        menuItems?: object[];
        modifiers?: object[];
        groups?: object[];
        addOnLinks?: object[];
        price?: string;
      } = {},
    ) => {
      const service = createService(
        menuItems,
        [],
        price ? { price } : null,
        groups,
        modifiers,
        addOnLinks,
      );
      const [item] = await service.resolveOrderItems(
        'org',
        [cartItem],
        'counter',
      );
      return item;
    };

    it('選了自備杯，快照標記自備杯並記下折價，單價少 5 元', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['own-cup'] } }),
      );

      expect(item.modifiers).toEqual([
        expect.objectContaining({
          customerProvidedCup: true,
          modifierId: 'own-cup',
          priceAdjustment: '-5.00',
        }),
      ]);
      expect(item.basePrice).toBe('100.00');
      expect(item.unitPrice).toBe('95.00');
    });

    it('選項沒有接上品牌目錄時不折', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['own-cup'] } }),
        { modifiers: [{ ...ownCup, catalogModifier: null }] },
      );

      expect(item.modifiers[0]).not.toHaveProperty('customerProvidedCup');
      expect(item.modifiers[0].priceAdjustment).toBeNull();
      expect(item.unitPrice).toBe('100.00');
    });

    it('一般選項不折', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['lid'] } }),
        { modifiers: [modifierOf('lid', false, '0.00')] },
      );

      expect(item.unitPrice).toBe('100.00');
    });

    it('選項在品牌目錄標了杯型或封口時記進快照，沒標的不帶', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['large', 'film', 'oat'] } }),
        {
          groups: [cupGroupOf(latte.id, 3)],
          modifiers: [
            {
              ...modifierOf('large', false),
              catalogModifier: {
                cupSeal: null,
                cupSize: '16oz',
                customerProvidedCup: false,
              },
            },
            {
              ...modifierOf('film', false),
              catalogModifier: {
                cupSeal: 'film',
                cupSize: null,
                customerProvidedCup: false,
              },
            },
            modifierOf('oat', false),
          ],
        },
      );

      expect(item.modifiers).toEqual([
        expect.objectContaining({ cupSize: '16oz', modifierId: 'large' }),
        expect.objectContaining({ cupSeal: 'film', modifierId: 'film' }),
        expect.objectContaining({ modifierId: 'oat' }),
      ]);
      expect(item.modifiers[0]).not.toHaveProperty('cupSeal');
      expect(item.modifiers[1]).not.toHaveProperty('cupSize');
      expect(item.modifiers[2]).not.toHaveProperty('cupSize');
      expect(item.modifiers[2]).not.toHaveProperty('cupSeal');
    });

    it('售價不到 5 元的飲品折到 0 元為止，快照記下實際折掉的金額', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['own-cup'] } }),
        { price: '3.00' },
      );

      expect(item.modifiers[0].priceAdjustment).toBe('-3.00');
      expect(item.unitPrice).toBe('0.00');
    });

    it('帶小數的售價折到 0 元時，單價不會變成 -0.00', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['own-cup', 'own-cup-2'] } }),
        {
          groups: [cupGroupOf(latte.id, 2)],
          modifiers: [ownCup, modifierOf('own-cup-2', true, '2.09')],
          price: '0.01',
        },
      );

      expect(item.unitPrice).toBe('0.00');
    });

    it('同一杯選了多個自備杯選項只折一次', async () => {
      const item = await resolve(
        cartItemOf({ modifiers: { sealing: ['own-cup', 'own-cup-2'] } }),
        {
          groups: [cupGroupOf(latte.id, 2)],
          modifiers: [ownCup, modifierOf('own-cup-2', true, '1.00')],
        },
      );

      expect(item.modifiers.map((m) => m.priceAdjustment)).toEqual([
        '-5.00',
        '1.00',
      ]);
      expect(item.unitPrice).toBe('96.00');
    });

    it('加購的飲品各自折，且只折到該杯 0 元為止，不影響主品項', async () => {
      const item = await resolve(
        cartItemOf({
          addOns: [
            { menuItemId: cookie.id, modifiers: { sealing: ['own-cup'] } },
          ],
          modifiers: { sealing: ['own-cup'] },
        }),
        {
          addOnLinks: [
            {
              addOnMenuItemId: cookie.id,
              addOnMenuSectionId: null,
              menuItemId: latte.id,
            },
          ],
          groups: [cupGroupOf(latte.id), cupGroupOf(cookie.id)],
          menuItems: [latte, cookie],
          price: '4.00',
        },
      );

      expect(item.addOns[0].modifiers[0]).toMatchObject({
        customerProvidedCup: true,
        priceAdjustment: '-4.00',
      });
      expect(item.modifiers[0].priceAdjustment).toBe('-4.00');
      expect(item.unitPrice).toBe('0.00');
    });

    it('主品項有加價選項時，加購杯的折扣不會吃到主品項', async () => {
      const item = await resolve(
        cartItemOf({
          addOns: [
            { menuItemId: cookie.id, modifiers: { sealing: ['own-cup'] } },
          ],
          modifiers: { sealing: ['oat'] },
        }),
        {
          addOnLinks: [
            {
              addOnMenuItemId: cookie.id,
              addOnMenuSectionId: null,
              menuItemId: latte.id,
            },
          ],
          groups: [cupGroupOf(latte.id), cupGroupOf(cookie.id)],
          menuItems: [latte, cookie],
          modifiers: [ownCup, modifierOf('oat', false, '10.00')],
          price: '2.00',
        },
      );

      expect(item.addOns[0].modifiers[0].priceAdjustment).toBe('-2.00');
      expect(item.unitPrice).toBe('12.00');
    });
  });

  describe('外帶飲品下單時決定封口，選了封口照選項，門市有包材設定時沒選用預設', () => {
    const drinkOf = (id: string, name: string) => ({
      ...menuItemOf(id, name),
      availableModes: ['counter', 'dineIn'],
      servingTemperatures: ['Hot', 'Iced'],
    });
    const drink = drinkOf('latte', '拿鐵');
    const tea = drinkOf('tea', '紅茶');
    const sealingOf = (id: string, catalogModifier: object) => ({
      availability: 'InStock',
      availableModes: ['counter', 'dineIn'],
      catalogModifier,
      displayName: { 'zh-TW': id },
      id,
      modifierGroup: { displayName: { 'zh-TW': '封口方式' }, menuId: MENU_ID },
      modifierGroupId: 'sealing',
      priceAdjustment: null,
    });
    const lid = sealingOf('lid', {
      cupSeal: 'lid',
      cupSize: null,
      customerProvidedCup: false,
    });
    const ownCup = sealingOf('own-cup', {
      cupSeal: null,
      cupSize: null,
      customerProvidedCup: true,
    });
    const untaggedLid = sealingOf('untagged-lid', {
      cupSeal: null,
      cupSize: null,
      customerProvidedCup: false,
    });
    const withPackaging = () => vi.fn().mockResolvedValue({ id: 'packaging' });

    const resolveAll = async (
      cartItems: CreateOrderItemDto[],
      {
        findTakeawayPackaging = withPackaging(),
        menuItems = [drink, tea],
        mode = 'counter',
      }: {
        findTakeawayPackaging?: ReturnType<typeof withPackaging>;
        menuItems?: object[];
        mode?: OrderMode;
      } = {},
    ) => {
      const service = createService(
        menuItems,
        [],
        null,
        [drink.id, tea.id].map((menuItemId) => ({
          menuItemId,
          modifierGroup: {
            id: 'sealing',
            maxSelectionCount: 1,
            minSelectionCount: 0,
            modifiers: [],
          },
        })),
        [lid, ownCup, untaggedLid],
        [
          {
            addOnMenuItemId: tea.id,
            addOnMenuSectionId: null,
            menuItemId: drink.id,
          },
        ],
        findTakeawayPackaging,
      );
      return service.resolveOrderItems('org', cartItems, mode);
    };

    const resolve = async (
      cartItem: CreateOrderItemDto,
      mode: OrderMode = 'counter',
      menuItems: object[] = [drink, tea],
    ) => {
      const [item] = await resolveAll([cartItem], { menuItems, mode });
      return item;
    };

    describe('門市還沒有任何外帶包材設定時不套用預設', () => {
      const withoutPackaging = () => vi.fn().mockResolvedValue(undefined);

      it('沒選封口存 null，加購也是', async () => {
        const [hot, iced] = await resolveAll(
          [
            cartItemOf({
              addOns: [
                {
                  menuItemId: tea.id,
                  modifiers: {},
                  servingTemperatureLevel: 'NoIce',
                },
              ],
              servingTemperatureLevel: 'Hot',
            }),
            cartItemOf({ servingTemperatureLevel: 'RegularIce' }),
          ],
          { findTakeawayPackaging: withoutPackaging() },
        );

        expect(hot.cupSeal).toBeNull();
        expect(hot.addOns[0]).not.toHaveProperty('cupSeal');
        expect(iced.cupSeal).toBeNull();
      });

      it('選了標了封口的選項就存選項的值', async () => {
        const [item] = await resolveAll(
          [
            cartItemOf({
              modifiers: { sealing: ['lid'] },
              servingTemperatureLevel: 'LessIce',
            }),
          ],
          { findTakeawayPackaging: withoutPackaging() },
        );

        expect(item.cupSeal).toBe('lid');
      });

      it('選了沒標封口的杯蓋選項時存 null，不會被當成封膜', async () => {
        const [item] = await resolveAll(
          [
            cartItemOf({
              modifiers: { sealing: ['untagged-lid'] },
              servingTemperatureLevel: 'LessIce',
            }),
          ],
          { findTakeawayPackaging: withoutPackaging() },
        );

        expect(item.cupSeal).toBeNull();
      });
    });

    it('門市有沒有包材設定每張單只查一次', async () => {
      const findTakeawayPackaging = withPackaging();

      await resolveAll(
        [
          cartItemOf({
            addOns: [
              {
                menuItemId: tea.id,
                modifiers: {},
                servingTemperatureLevel: 'NoIce',
              },
            ],
            servingTemperatureLevel: 'Hot',
          }),
          cartItemOf({ servingTemperatureLevel: 'RegularIce' }),
        ],
        { findTakeawayPackaging },
      );

      expect(findTakeawayPackaging).toHaveBeenCalledTimes(1);
    });

    it('外帶熱飲沒選封口也用封膜', async () => {
      const item = await resolve(
        cartItemOf({ servingTemperatureLevel: 'Hot' }),
      );

      expect(item.cupSeal).toBe('film');
    });

    it('外帶冰飲沒選封口用封膜', async () => {
      const item = await resolve(
        cartItemOf({ servingTemperatureLevel: 'RegularIce' }),
      );

      expect(item.cupSeal).toBe('film');
    });

    it('冰飲選了杯蓋就用杯蓋', async () => {
      const item = await resolve(
        cartItemOf({
          modifiers: { sealing: ['lid'] },
          servingTemperatureLevel: 'LessIce',
        }),
      );

      expect(item.cupSeal).toBe('lid');
    });

    it('自備杯、內用、不分冷熱的品項沒有封口', async () => {
      const ownCupItem = await resolve(
        cartItemOf({
          modifiers: { sealing: ['own-cup'] },
          servingTemperatureLevel: 'Hot',
        }),
      );
      const dineInItem = await resolve(
        cartItemOf({ servingTemperatureLevel: 'Hot' }),
        'dineIn',
      );
      const noTemperatureItem = await resolve(cartItemOf(), 'counter', [
        { ...drink, servingTemperatures: [] },
        tea,
      ]);

      expect(ownCupItem.cupSeal).toBeNull();
      expect(dineInItem.cupSeal).toBeNull();
      expect(noTemperatureItem.cupSeal).toBeNull();
    });

    it('加購的飲品各自決定封口，自備杯不帶', async () => {
      const item = await resolve(
        cartItemOf({
          addOns: [
            {
              menuItemId: tea.id,
              modifiers: {},
              servingTemperatureLevel: 'NoIce',
            },
            {
              menuItemId: tea.id,
              modifiers: { sealing: ['own-cup'] },
              servingTemperatureLevel: 'Hot',
            },
          ],
          servingTemperatureLevel: 'Hot',
        }),
      );

      expect(item.cupSeal).toBe('film');
      expect(item.addOns[0].cupSeal).toBe('film');
      expect(item.addOns[1]).not.toHaveProperty('cupSeal');
    });

    it('內用的加購飲品不帶封口', async () => {
      const item = await resolve(
        cartItemOf({
          addOns: [
            {
              menuItemId: tea.id,
              modifiers: {},
              servingTemperatureLevel: 'NoIce',
            },
          ],
          servingTemperatureLevel: 'Hot',
        }),
        'dineIn',
      );

      expect(item.addOns[0]).not.toHaveProperty('cupSeal');
    });
  });

  describe('限購以單筆合計，登入會員另加今日已買', () => {
    const cart = [
      cartItemOf({ quantity: 2 }),
      cartItemOf({
        addOns: [{ menuItemId: latte.id, modifiers: {} }],
        menuItemId: cookie.id,
        quantity: 1,
      }),
    ];
    const serviceWith = (
      maxValue: number,
      execute = vi.fn().mockResolvedValue({ rows: [] }),
    ) =>
      createService(
        [latte, cookie],
        [],
        null,
        [],
        [],
        [
          {
            addOnMenuItemId: latte.id,
            addOnMenuSectionId: null,
            menuItemId: cookie.id,
          },
        ],
        undefined,
        { eligibleQuantityOf: { [latte.id]: { maxValue } }, execute },
      );

    it('不同品項列與作為加購品的份數合計超過上限就擋下，未登入不查已買', async () => {
      const execute = vi.fn();

      await expect(
        serviceWith(2, execute).resolveOrderItems('org', cart, 'counter'),
      ).rejects.toThrow('common.orders.eligibleQuantityExceeded:拿鐵');
      await expect(
        serviceWith(3, execute).resolveOrderItems('org', cart, 'counter'),
      ).resolves.toHaveLength(2);
      expect(execute).not.toHaveBeenCalled();
    });

    it('登入會員加上今日已買的份數比對，錯誤帶出還可買的份數', async () => {
      const execute = vi
        .fn()
        .mockResolvedValue({ rows: [{ id: latte.id, quantity: 2 }] });

      await expect(
        serviceWith(4, execute).resolveOrderItems(
          'org',
          cart,
          'counter',
          null,
          'member',
        ),
      ).rejects.toThrow('common.orders.memberEligibleQuantityExceeded:拿鐵:2');
      await expect(
        serviceWith(5, execute).resolveOrderItems(
          'org',
          cart,
          'counter',
          null,
          'member',
        ),
      ).resolves.toHaveLength(2);
    });
  });
});

describe('OrderPricingService.resolveEachOrderItem', () => {
  it('點不了的品項回傳送單時會拋出的錯誤，其餘照常計價，整份購物車只載入一次菜單', async () => {
    const findTakeawayPackaging = vi.fn().mockResolvedValue(undefined);
    const service = createService(
      [latte, { ...cookie, sweetness: 'Adjustable' }],
      [],
      null,
      [],
      [],
      [],
      findTakeawayPackaging,
    );

    const prices = await service.resolveEachOrderItem(
      'org',
      [
        cartItemOf({ quantity: 2 }),
        cartItemOf({ menuItemId: cookie.id }),
        cartItemOf({ menuItemId: 'deleted' }),
      ],
      'counter',
      null,
    );

    expect(prices).toMatchObject([
      { menuItemId: latte.id, orderQuantity: 2, unitPrice: '100.00' },
      { response: { code: 'menuItemOptionsInvalid' } },
      { response: { code: 'menuChanged' } },
    ]);
    expect(findTakeawayPackaging).toHaveBeenCalledTimes(1);
  });

  it('限購逐列比對，不把各列的份數加總', async () => {
    const service = createService([latte], [], null, [], [], [], undefined, {
      eligibleQuantityOf: { [latte.id]: { maxValue: 2 } },
    });

    await expect(
      service.resolveEachOrderItem(
        'org',
        [
          cartItemOf({ quantity: 2 }),
          cartItemOf({ quantity: 2 }),
          cartItemOf({ quantity: 3 }),
        ],
        'counter',
        null,
      ),
    ).resolves.toMatchObject([
      { orderQuantity: 2 },
      { orderQuantity: 2 },
      { response: { code: 'eligibleQuantityExceeded' } },
    ]);
  });

  it('combineLimits 時限購以先前通過的列合計，超過的列回傳錯誤', async () => {
    const service = createService([latte], [], null, [], [], [], undefined, {
      eligibleQuantityOf: { [latte.id]: { maxValue: 3 } },
    });

    await expect(
      service.resolveEachOrderItem(
        'org',
        [
          cartItemOf({ quantity: 2 }),
          cartItemOf({ quantity: 2 }),
          cartItemOf({ quantity: 1 }),
        ],
        'counter',
        null,
        { combineLimits: true },
      ),
    ).resolves.toMatchObject([
      { orderQuantity: 2 },
      { response: { code: 'eligibleQuantityExceeded' } },
      { orderQuantity: 1 },
    ]);
  });

  it('不是客人造成的錯誤照樣拋出', async () => {
    const service = createService(
      [latte],
      [],
      null,
      [],
      [],
      [],
      vi.fn().mockRejectedValue(new Error('connection lost')),
    );

    await expect(
      service.resolveEachOrderItem('org', [cartItemOf()], 'counter', null),
    ).rejects.toThrow('connection lost');
  });
});

describe('OrderPricingService.quoteOrderItems', () => {
  it('每列回傳單價與小計，點不了的列回傳原因且不計入合計', async () => {
    const service = createService([latte], [], { price: '99.75' });

    await expect(
      service.quoteOrderItems(
        'org',
        [
          cartItemOf({ quantity: 2 }),
          cartItemOf({ menuItemId: 'deleted' }),
          cartItemOf(),
        ],
        'counter',
      ),
    ).resolves.toEqual({
      items: [
        {
          amount: '199.50',
          prepaidDiscount: '0.00',
          promotions: [],
          staffMealDiscount: '0.00',
          unavailable: null,
          unitPrice: '99.75',
        },
        {
          amount: null,
          prepaidDiscount: null,
          promotions: null,
          staffMealDiscount: null,
          unavailable: {
            code: 'menuChanged',
            message: 'common.orders.menuChanged',
          },
          unitPrice: null,
        },
        {
          amount: '99.75',
          prepaidDiscount: '0.00',
          promotions: [],
          staffMealDiscount: '0.00',
          unavailable: null,
          unitPrice: '99.75',
        },
      ],
      ownCupCouponQuantity: 0,
      ownCupDiscount: '0.00',
      staffDiscount: null,
      staffMealBlockedBy: null,
      subtotal: '299.00',
      total: '299.00',
    });
  });

  it('自備杯折抵算進單價，與送單的單價相同', async () => {
    const service = createService(
      [latte],
      [],
      null,
      [
        {
          menuItemId: latte.id,
          modifierGroup: {
            id: 'sealing',
            maxSelectionCount: 1,
            minSelectionCount: 0,
            modifiers: [],
          },
        },
      ],
      [
        {
          availability: 'InStock',
          availableModes: ['counter'],
          catalogModifier: { customerProvidedCup: true },
          displayName: { 'zh-TW': '自備杯' },
          id: 'own-cup',
          modifierGroup: {
            displayName: { 'zh-TW': '封口方式' },
            menuId: MENU_ID,
          },
          modifierGroupId: 'sealing',
          priceAdjustment: null,
        },
      ],
    );
    const items = [
      cartItemOf({ modifiers: { sealing: ['own-cup'] }, quantity: 3 }),
    ];

    const [ordered] = await service.resolveOrderItems('org', items, 'counter');
    const quote = await service.quoteOrderItems('org', items, 'counter');

    expect(quote).toEqual({
      items: [
        {
          amount: '285.00',
          prepaidDiscount: '0.00',
          promotions: [],
          staffMealDiscount: '0.00',
          unavailable: null,
          unitPrice: ordered.unitPrice,
        },
      ],
      ownCupCouponQuantity: 0,
      ownCupDiscount: '0.00',
      staffDiscount: null,
      staffMealBlockedBy: null,
      subtotal: '285.00',
      total: '285.00',
    });
  });

  it('沒有品項時不載入菜單，合計為 0', async () => {
    const findTakeawayPackaging = vi.fn();
    const service = createService(
      [latte],
      [],
      null,
      [],
      [],
      [],
      findTakeawayPackaging,
    );

    await expect(
      service.quoteOrderItems('org', [], 'counter'),
    ).resolves.toEqual({
      items: [],
      ownCupCouponQuantity: 0,
      ownCupDiscount: '0.00',
      staffDiscount: null,
      staffMealBlockedBy: null,
      subtotal: '0.00',
      total: '0.00',
    });
    expect(findTakeawayPackaging).not.toHaveBeenCalled();
  });
});

describe('選項限購以選了它的品項與加購份數合計，登入會員另加今日已買', () => {
  const oat = {
    availability: 'InStock',
    availableModes: ['counter'],
    catalogModifier: null,
    displayName: { 'zh-TW': '燕麥奶' },
    eligibleQuantity: { maxValue: 3 },
    id: 'oat',
    modifierGroup: { displayName: { 'zh-TW': '奶類' }, menuId: MENU_ID },
    modifierGroupId: 'milk',
    priceAdjustment: '10.00',
  };
  const cart = [
    cartItemOf({ modifiers: { milk: [oat.id] }, quantity: 2 }),
    cartItemOf({
      addOns: [{ menuItemId: latte.id, modifiers: { milk: [oat.id] } }],
      menuItemId: cookie.id,
    }),
  ];
  const serviceWith = (maxValue: number, execute = vi.fn()) =>
    createService(
      [latte, cookie],
      [],
      null,
      [
        {
          menuItemId: latte.id,
          modifierGroup: {
            id: 'milk',
            maxSelectionCount: 1,
            minSelectionCount: 0,
            modifiers: [oat],
          },
        },
      ],
      [{ ...oat, eligibleQuantity: { maxValue } }],
      [
        {
          addOnMenuItemId: latte.id,
          addOnMenuSectionId: null,
          menuItemId: cookie.id,
        },
      ],
      undefined,
      { execute },
    );

  it('品項與加購帶的份數合計超過上限就以選項名稱擋下，未登入不查已買', async () => {
    const execute = vi.fn();

    await expect(
      serviceWith(2, execute).resolveOrderItems('org', cart, 'counter'),
    ).rejects.toThrow('common.orders.eligibleQuantityExceeded:燕麥奶');
    await expect(
      serviceWith(3, execute).resolveOrderItems('org', cart, 'counter'),
    ).resolves.toHaveLength(2);
    expect(execute).not.toHaveBeenCalled();
  });

  it('登入會員加上今日已買的份數比對，錯誤帶出還可買的份數', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ rows: [{ id: oat.id, quantity: 1 }] });

    await expect(
      serviceWith(3, execute).resolveOrderItems(
        'org',
        cart,
        'counter',
        null,
        'member',
      ),
    ).rejects.toThrow('common.orders.memberEligibleQuantityExceeded:燕麥奶:2');
    await expect(
      serviceWith(4, execute).resolveOrderItems(
        'org',
        cart,
        'counter',
        null,
        'member',
      ),
    ).resolves.toHaveLength(2);
  });

  it('逐列試算只比對各列自己的份數', async () => {
    await expect(
      serviceWith(2).resolveEachOrderItem('org', cart, 'counter', null),
    ).resolves.toMatchObject([{ orderQuantity: 2 }, { orderQuantity: 1 }]);
    await expect(
      serviceWith(1).resolveEachOrderItem('org', cart, 'counter', null),
    ).resolves.toMatchObject([
      { response: { code: 'eligibleQuantityExceeded' } },
      { orderQuantity: 1 },
    ]);
  });
});

describe('客製選項限定供應溫度', () => {
  const drink = {
    ...menuItemOf('latte', '拿鐵'),
    servingTemperatures: ['Hot', 'Iced'],
  };
  const cheeseFoamOf = (id: string, servingTemperatures: string[] | null) => ({
    availability: 'InStock',
    availableModes: ['counter'],
    catalogModifier: {
      cupSeal: null,
      cupSize: null,
      customerProvidedCup: false,
      servingTemperatures,
    },
    displayName: { 'zh-TW': id },
    id,
    modifierGroup: { displayName: { 'zh-TW': '奶蓋' }, menuId: MENU_ID },
    modifierGroupId: 'foam',
    priceAdjustment: '20.00',
  });
  const icedFoam = cheeseFoamOf('iced-foam', ['Iced']);
  const anyFoam = cheeseFoamOf('any-foam', null);

  const serviceOf = (
    minSelectionCount: number,
    modifiers: ReturnType<typeof cheeseFoamOf>[],
    menuItems: object[] = [drink],
  ) =>
    createService(
      menuItems,
      [],
      null,
      [
        {
          menuItemId: drink.id,
          modifierGroup: {
            id: 'foam',
            maxSelectionCount: 1,
            minSelectionCount,
            modifiers,
          },
        },
      ],
      modifiers,
    );

  it('冰飲可以選限冰飲的選項', async () => {
    const [item] = await serviceOf(0, [icedFoam]).resolveOrderItems(
      'org',
      [
        cartItemOf({
          modifiers: { foam: [icedFoam.id] },
          servingTemperatureLevel: 'LessIce',
        }),
      ],
      'counter',
    );

    expect(item.modifiers.map(({ modifierId }) => modifierId)).toEqual([
      icedFoam.id,
    ]);
  });

  it('熱飲選了限冰飲的選項就擋下，不限溫度的選項照樣可選', async () => {
    const service = serviceOf(0, [icedFoam, anyFoam]);

    await expect(
      service.resolveOrderItems(
        'org',
        [
          cartItemOf({
            modifiers: { foam: [icedFoam.id] },
            servingTemperatureLevel: 'Hot',
          }),
        ],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');

    const [item] = await service.resolveOrderItems(
      'org',
      [
        cartItemOf({
          modifiers: { foam: [anyFoam.id] },
          servingTemperatureLevel: 'Hot',
        }),
      ],
      'counter',
    );
    expect(item.modifiers.map(({ modifierId }) => modifierId)).toEqual([
      anyFoam.id,
    ]);
  });

  it('必選群組的選項在這個溫度全被擋下時不必選，仍有可選的選項時必選', async () => {
    const [item] = await serviceOf(1, [icedFoam]).resolveOrderItems(
      'org',
      [cartItemOf({ servingTemperatureLevel: 'Warm' })],
      'counter',
    );
    expect(item.modifiers).toEqual([]);

    await expect(
      serviceOf(1, [icedFoam]).resolveOrderItems(
        'org',
        [cartItemOf({ servingTemperatureLevel: 'NoIce' })],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:拿鐵');
  });

  it('加購的飲品用自己的溫度判斷，不看主品項的溫度', async () => {
    const tea = {
      ...menuItemOf('tea', '紅茶'),
      servingTemperatures: ['Hot', 'Iced'],
    };
    const modifiers = [icedFoam];
    const service = createService(
      [drink, tea],
      [],
      null,
      [drink.id, tea.id].map((menuItemId) => ({
        menuItemId,
        modifierGroup: {
          id: 'foam',
          maxSelectionCount: 1,
          minSelectionCount: 0,
          modifiers,
        },
      })),
      modifiers,
      [
        {
          addOnMenuItemId: tea.id,
          addOnMenuSectionId: null,
          menuItemId: drink.id,
        },
      ],
    );
    const withAddOn = (level: 'Hot' | 'NoIce') =>
      cartItemOf({
        servingTemperatureLevel: 'Hot',
        addOns: [
          {
            menuItemId: tea.id,
            modifiers: { foam: [icedFoam.id] },
            servingTemperatureLevel: level,
          },
        ],
      });

    const [item] = await service.resolveOrderItems(
      'org',
      [withAddOn('NoIce')],
      'counter',
    );
    expect(
      item.addOns[0].modifiers.map(({ modifierId }) => modifierId),
    ).toEqual([icedFoam.id]);
    await expect(
      service.resolveOrderItems('org', [withAddOn('Hot')], 'counter'),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:紅茶');

    const [reconciled] = await service.reconcileCustomizations(
      'org',
      [withAddOn('Hot')],
      'counter',
    );
    expect(reconciled).toMatchObject({
      customizationChanged: true,
      addOns: [{ menuItemId: tea.id, modifiers: {} }],
    });
  });

  it('沒有供應溫度的品項不受溫度條件限制', async () => {
    const food = { ...drink, servingTemperatures: [] };

    const [item] = await serviceOf(1, [icedFoam], [food]).resolveOrderItems(
      'org',
      [cartItemOf({ modifiers: { foam: [icedFoam.id] } })],
      'counter',
    );

    expect(item.modifiers.map(({ modifierId }) => modifierId)).toEqual([
      icedFoam.id,
    ]);
  });

  it('再點一次時拿掉這個溫度不能選的選項，並標記客製已變更', async () => {
    const [item] = await serviceOf(0, [icedFoam]).reconcileCustomizations(
      'org',
      [
        cartItemOf({
          modifiers: { foam: [icedFoam.id] },
          servingTemperatureLevel: 'Hot',
        }),
      ],
      'counter',
    );

    expect(item).toMatchObject({
      customizationChanged: true,
      modifiers: {},
      servingTemperatureLevel: 'Hot',
    });
  });
});

describe('品項停用的客製選項', () => {
  const drink = {
    ...menuItemOf('malt-latte', '麥芽可可拿鐵'),
    catalogItemId: 'catalog-malt-latte',
  };
  const tea = {
    ...menuItemOf('tea', '紅茶'),
    catalogItemId: 'catalog-tea',
  };
  const toppingOf = (id: string) => ({
    availability: 'InStock',
    availableModes: ['counter'],
    catalogModifier: {
      cupSeal: null,
      cupSize: null,
      customerProvidedCup: false,
      servingTemperatures: null,
    },
    catalogModifierId: id,
    displayName: { 'zh-TW': id },
    id,
    modifierGroup: { displayName: { 'zh-TW': '加料' }, menuId: MENU_ID },
    modifierGroupId: 'topping',
    priceAdjustment: '20.00',
  });
  const matcha = toppingOf('matcha');
  const boba = toppingOf('boba');
  const excludedModifiers = [
    { menuItemId: drink.id, catalogModifierId: matcha.catalogModifierId },
  ];

  const serviceOf = (
    minSelectionCount: number,
    modifiers: ReturnType<typeof toppingOf>[],
    menuItemAddOns: object[] = [],
  ) =>
    createService(
      [drink, tea],
      [],
      null,
      [drink.id, tea.id].map((menuItemId) => ({
        menuItemId,
        modifierGroup: {
          id: 'topping',
          maxSelectionCount: 1,
          minSelectionCount,
          modifiers,
        },
      })),
      modifiers,
      menuItemAddOns,
      undefined,
      { excludedModifiers },
    );

  it('選了品項停用的選項就擋下，其他選項與其他品項不受影響', async () => {
    const service = serviceOf(0, [matcha, boba]);

    await expect(
      service.resolveOrderItems(
        'org',
        [
          cartItemOf({
            menuItemId: drink.id,
            modifiers: { topping: [matcha.id] },
          }),
        ],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:麥芽可可拿鐵');

    const items = await service.resolveOrderItems(
      'org',
      [
        cartItemOf({
          menuItemId: drink.id,
          modifiers: { topping: [boba.id] },
        }),
        cartItemOf({
          menuItemId: tea.id,
          modifiers: { topping: [matcha.id] },
        }),
      ],
      'counter',
    );
    expect(
      items.map(({ modifiers }) =>
        modifiers.map(({ modifierId }) => modifierId),
      ),
    ).toEqual([[boba.id], [matcha.id]]);
  });

  it('必選群組的選項全被這個品項停用時不必選，其他品項仍必選', async () => {
    const service = serviceOf(1, [matcha]);

    const [item] = await service.resolveOrderItems(
      'org',
      [cartItemOf({ menuItemId: drink.id })],
      'counter',
    );
    expect(item.modifiers).toEqual([]);

    await expect(
      service.resolveOrderItems(
        'org',
        [cartItemOf({ menuItemId: tea.id })],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:紅茶');
  });

  it('加購品用自己的停用清單，不看主品項的', async () => {
    const service = serviceOf(
      0,
      [matcha],
      [
        {
          addOnMenuItemId: drink.id,
          addOnMenuSectionId: null,
          menuItemId: tea.id,
        },
        {
          addOnMenuItemId: tea.id,
          addOnMenuSectionId: null,
          menuItemId: drink.id,
        },
      ],
    );
    const withAddOn = (menuItemId: string, addOnMenuItemId: string) =>
      cartItemOf({
        menuItemId,
        addOns: [
          { menuItemId: addOnMenuItemId, modifiers: { topping: [matcha.id] } },
        ],
      });

    const [item] = await service.resolveOrderItems(
      'org',
      [withAddOn(drink.id, tea.id)],
      'counter',
    );
    expect(
      item.addOns[0].modifiers.map(({ modifierId }) => modifierId),
    ).toEqual([matcha.id]);
    await expect(
      service.resolveOrderItems(
        'org',
        [withAddOn(tea.id, drink.id)],
        'counter',
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:麥芽可可拿鐵');
  });

  it('再點一次時拿掉品項停用的選項，並標記客製已變更', async () => {
    const [item] = await serviceOf(0, [matcha, boba]).reconcileCustomizations(
      'org',
      [
        cartItemOf({
          menuItemId: drink.id,
          modifiers: { topping: [matcha.id] },
        }),
      ],
      'counter',
    );

    expect(item).toMatchObject({ customizationChanged: true, modifiers: {} });
  });
});

describe('客製選項之間的需要與排除條件', () => {
  const drink = menuItemOf('drink', '奶茶');
  const optionOf = (
    groupId: string,
    id: string,
    servingTemperatures: string[] | null = null,
  ) => ({
    availability: 'InStock',
    availableModes: ['counter'],
    catalogModifier: {
      cupSeal: null,
      cupSize: null,
      customerProvidedCup: false,
      servingTemperatures,
    },
    catalogModifierId: id,
    displayName: { 'zh-TW': id },
    id,
    modifierGroup: { displayName: { 'zh-TW': groupId }, menuId: MENU_ID },
    modifierGroupId: groupId,
    priceAdjustment: null,
  });
  const small = optionOf('size', 'small');
  const large = optionOf('size', 'large');
  const boba = optionOf('topping', 'boba');
  const jelly = optionOf('topping', 'jelly');
  const foam = optionOf('topping', 'foam');
  const ownCup = optionOf('topping', 'own-cup');
  const rules = [
    {
      catalogModifierId: boba.catalogModifierId,
      otherCatalogModifierId: large.catalogModifierId,
      kind: 'requires' as const,
    },
    {
      catalogModifierId: foam.catalogModifierId,
      otherCatalogModifierId: jelly.catalogModifierId,
      kind: 'excludes' as const,
    },
  ];
  const jellyNeedsPudding = {
    catalogModifierId: jelly.catalogModifierId,
    otherCatalogModifierId: 'catalog-pudding',
    kind: 'requires' as const,
  };
  const ownCupExcludesSizes = [small, large].map(({ catalogModifierId }) => ({
    catalogModifierId: ownCup.catalogModifierId,
    otherCatalogModifierId: catalogModifierId,
    kind: 'excludes' as const,
  }));

  const serviceOf = (
    toppings: ReturnType<typeof optionOf>[],
    {
      minToppings = 0,
      modifierRules = rules,
      item = drink as object,
      sizes = [small, large],
      excludedModifiers = [] as {
        menuItemId: string;
        catalogModifierId: string;
      }[],
    } = {},
  ) => {
    return createService(
      [item],
      [],
      null,
      [
        {
          menuItemId: drink.id,
          modifierGroup: {
            id: 'size',
            maxSelectionCount: 1,
            minSelectionCount: 1,
            modifiers: sizes,
          },
        },
        {
          menuItemId: drink.id,
          modifierGroup: {
            id: 'topping',
            maxSelectionCount: 2,
            minSelectionCount: minToppings,
            modifiers: toppings,
          },
        },
      ],
      [...sizes, ...toppings],
      [],
      undefined,
      { excludedModifiers, modifierRules },
    );
  };
  const order = (
    service: OrderPricingService,
    size: { id: string } | null,
    toppings: { id: string }[],
    servingTemperatureLevel?: CreateOrderItemDto['servingTemperatureLevel'],
  ) =>
    service.resolveOrderItems(
      'org',
      [
        cartItemOf({
          menuItemId: drink.id,
          servingTemperatureLevel,
          modifiers: {
            size: size ? [size.id] : [],
            topping: toppings.map(({ id }) => id),
          },
        }),
      ],
      'counter',
    );

  it('需要的選項沒選就擋下，選了才放行', async () => {
    const service = serviceOf([boba, jelly, foam]);

    await expect(order(service, small, [boba])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    const [item] = await order(service, large, [boba]);
    expect(item.modifiers.map(({ modifierId }) => modifierId)).toEqual([
      large.id,
      boba.id,
    ]);
  });

  it('排除雙向生效：規則設在任一邊，兩個一起選都擋下', async () => {
    const service = serviceOf([boba, jelly, foam]);

    await expect(order(service, large, [foam, jelly])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(order(service, large, [jelly, foam])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(order(service, large, [foam, boba])).resolves.toHaveLength(1);
  });

  it('需要的選項都不在這個品項上時，這個選項在品項上不可選', async () => {
    await expect(
      order(
        serviceOf([boba, jelly, foam], {
          modifierRules: [...rules, jellyNeedsPudding],
        }),
        large,
        [jelly],
      ),
    ).rejects.toThrow('common.orders.menuItemOptionsInvalid:奶茶');
  });

  it('沒有任何條件時行為不變', async () => {
    await expect(
      order(serviceOf([boba, jelly, foam], { modifierRules: [] }), small, [
        foam,
        jelly,
      ]),
    ).resolves.toHaveLength(1);
  });

  it('必選群組的選項都因需要的選項不在品項上而不可選時不必選', async () => {
    await expect(
      order(
        serviceOf([jelly], {
          minToppings: 1,
          modifierRules: [jellyNeedsPudding],
        }),
        small,
        [],
      ),
    ).resolves.toHaveLength(1);
  });

  it('需要的選項在品項上但還沒選時，必選群組仍必選', async () => {
    const service = serviceOf([boba], { minToppings: 1 });

    await expect(order(service, small, [])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(order(service, large, [boba])).resolves.toHaveLength(1);
  });

  it('需要的選項被這個品項停用時，視為不在品項上：依賴它的選項不可選，必選群組豁免', async () => {
    const service = serviceOf([boba], {
      minToppings: 1,
      excludedModifiers: [
        { menuItemId: drink.id, catalogModifierId: large.catalogModifierId },
      ],
    });

    await expect(order(service, small, [])).resolves.toHaveLength(1);
    await expect(order(service, small, [boba])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
  });

  it('需要的選項因品項選的溫度不可選時，依賴它的選項不可選，必選群組豁免', async () => {
    const icedLarge = optionOf('size', 'large', ['Iced']);
    const service = serviceOf([boba], {
      minToppings: 1,
      item: { ...drink, servingTemperatures: ['Hot', 'Iced'] },
      sizes: [small, icedLarge],
    });

    await expect(order(service, small, [], 'Hot')).resolves.toHaveLength(1);
    await expect(order(service, small, [boba], 'Hot')).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(order(service, small, [], 'RegularIce')).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(
      order(service, icedLarge, [boba], 'RegularIce'),
    ).resolves.toHaveLength(1);
  });

  it('選了排除整個必選群組的選項時，該群組仍必選，兩邊都擋下', async () => {
    const service = serviceOf([ownCup], {
      modifierRules: ownCupExcludesSizes,
    });

    await expect(order(service, null, [ownCup])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(order(service, small, [ownCup])).rejects.toThrow(
      'common.orders.menuItemOptionsInvalid:奶茶',
    );
    await expect(order(service, small, [])).resolves.toHaveLength(1);
  });

  it('再點一次時拿掉條件不成立的選項，並標記客製已變更', async () => {
    const service = serviceOf([boba, jelly, foam]);
    const reconcile = (size: { id: string }, toppings: { id: string }[]) =>
      service.reconcileCustomizations(
        'org',
        [
          cartItemOf({
            menuItemId: drink.id,
            modifiers: {
              size: [size.id],
              topping: toppings.map(({ id }) => id),
            },
          }),
        ],
        'counter',
      );

    expect((await reconcile(small, [boba]))[0]).toMatchObject({
      customizationChanged: true,
      modifiers: { size: [small.id] },
    });
    expect((await reconcile(large, [foam, jelly]))[0]).toMatchObject({
      customizationChanged: true,
      modifiers: { size: [large.id] },
    });
    expect((await reconcile(large, [boba, foam]))[0]).toMatchObject({
      customizationChanged: false,
      modifiers: { size: [large.id], topping: [boba.id, foam.id] },
    });
  });

  it('再點一次時拿掉與必選群組互斥的選項，必選群組沒選時標記客製已變更', async () => {
    const [item] = await serviceOf([ownCup], {
      modifierRules: ownCupExcludesSizes,
    }).reconcileCustomizations(
      'org',
      [
        cartItemOf({
          menuItemId: drink.id,
          modifiers: { size: [large.id], topping: [ownCup.id] },
        }),
      ],
      'counter',
    );

    expect(item).toMatchObject({ customizationChanged: true, modifiers: {} });
  });
});

describe('品項內容、售價與供應狀態來自品牌目錄', () => {
  const resolve = (
    item: object,
    options: Parameters<typeof createService>[7] = {},
    sections: { id: string; parentSectionId: string | null }[] = [],
  ) =>
    createService(
      [item],
      sections,
      null,
      [],
      [],
      [],
      undefined,
      options,
    ).resolveOrderItems('org', [cartItemOf()], 'counter');

  it('門市沒填售價時用品牌建議價，品牌促銷進行中優先', async () => {
    vi.useFakeTimers({
      now: new Date('2026-06-15T04:00:00Z'),
      toFake: ['Date'],
    });
    try {
      const [plain] = await resolve(
        { ...latte, suggestedPrice: '120.00' },
        { offerPriceOf: { [latte.id]: null } },
      );
      const [promo] = await resolve(
        {
          ...latte,
          suggestedPrice: '120.00',
          priceSpecification: {
            price: '99.00',
            validFrom: '2026-06-01',
            validThrough: '2026-06-30',
          },
        },
        { offerPriceOf: { [latte.id]: null } },
      );
      const [storePriced] = await resolve(
        { ...latte, suggestedPrice: '120.00' },
        { offerPriceOf: { [latte.id]: '110.00' } },
      );

      expect(plain.unitPrice).toBe('120.00');
      expect(promo.unitPrice).toBe('99.00');
      expect(storePriced.unitPrice).toBe('110.00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('門市與品牌都沒有價格時擋下', async () => {
    await expect(
      resolve(latte, { offerPriceOf: { [latte.id]: null } }),
    ).rejects.toThrow('common.orders.menuItemUnavailable:拿鐵');
  });

  it('品牌停售的品項不能點', async () => {
    await expect(resolve({ ...latte, discontinued: true })).rejects.toThrow(
      'common.orders.menuItemUnavailable:拿鐵',
    );
  });

  it('門市隱藏上層分類時底下的品項不能點', async () => {
    await expect(
      resolve(
        { ...latte, menuSectionId: 'oolong' },
        { hiddenSectionIds: ['drinks'] },
        [
          { id: 'drinks', parentSectionId: null },
          { id: 'oolong', parentSectionId: 'drinks' },
        ],
      ),
    ).rejects.toThrow('common.orders.menuItemUnavailable:拿鐵');
  });

  it('結果帶目錄品項 id，加購品的快照也帶', async () => {
    const drink = { ...latte, catalogItemId: 'catalog-latte' };
    const [item] = await createService(
      [drink, cookie],
      [],
      null,
      [],
      [],
      [{ menuItemId: drink.id, addOnMenuItemId: cookie.id }],
    ).resolveOrderItems(
      'org',
      [cartItemOf({ addOns: [{ menuItemId: cookie.id, modifiers: {} }] })],
      'counter',
    );

    expect(item.catalogItemId).toBe('catalog-latte');
    expect(item.addOns[0]?.catalogItemId).toBe(cookie.id);
  });
});
