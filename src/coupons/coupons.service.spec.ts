import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { seedStoreMenu } from '../../test/store-menu.js';
import { createPGlite } from '../../test/pglite.js';
import { auditLog } from '../db/schema/audit.js';
import type { Coupon } from '../db/schema/coupons.js';
import { coupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import { menu } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';

import { buildRefundPlan } from '../ecpay/utils/refund-plan.js';

import { CouponsService } from './coupons.service.js';

const ORG_ID = 'org';

const items = [
  {
    catalogItemId: 'latte',
    menuItemId: 'latte-listing',
    menuSectionIds: ['coffee'],
    orderQuantity: 2,
    unitPrice: '65.00',
  },
  {
    catalogItemId: 'cake',
    menuItemId: 'cake-listing',
    menuSectionIds: ['dessert'],
    orderQuantity: 1,
    unitPrice: '89.50',
  },
] as ResolvedOrderItem[];

const baseCoupon: Partial<Coupon> = {
  applicableOrganizationIds: null,
  code: 'CODE',
  discountCurrency: 'TWD',
  discountType: 'fixed',
  discountValue: '50',
  id: 'coupon',
  isActive: true,
  isPublic: false,
  issueTrigger: null,
  maxDiscountedQuantity: null,
  menuItemIds: null,
  menuSectionIds: null,
  minSubtotal: null,
  newCustomerOnly: false,
  perUserLimit: null,
  pointsCost: null,
  requiredMenuSectionIds: null,
  scope: 'order',
  totalLimit: null,
  usedCount: 0,
  validFrom: null,
  validThrough: null,
};

const applicableOf = (
  coupon: Partial<Coupon>,
  currency = 'TWD',
  orderItems = items,
) => {
  const db = {
    query: {
      coupon: {
        findMany: vi.fn().mockResolvedValue([{ ...baseCoupon, ...coupon }]),
      },
      organization: { findFirst: vi.fn().mockResolvedValue({ currency }) },
    },
  };
  const service = new CouponsService(
    db as unknown as DrizzleDB,
    {} as OrderPricingService,
  );

  return service.getApplicableCoupon(ORG_ID, 'code', orderItems, null);
};

const discountOf = (coupon: Partial<Coupon>) =>
  applicableOf(coupon).then(({ discount }) => discount);

describe('CouponsService.getApplicableCoupon 折扣金額', () => {
  it('百分比折扣四捨五入到整數', async () => {
    // 219.5 × 15% = 32.925
    await expect(
      discountOf({ discountType: 'percentage', discountValue: '15' }),
    ).resolves.toBe(33);
  });

  it('定額折扣不超過小計', async () => {
    await expect(discountOf({ discountValue: '500' })).resolves.toBe(220);
  });

  it('指定品項只折該品項的金額', async () => {
    await expect(
      discountOf({
        discountType: 'percentage',
        discountValue: '50',
        menuItemIds: ['latte'],
        scope: 'item',
      }),
    ).resolves.toBe(65);
  });

  it('指定分類的定額折扣以該分類金額為上限', async () => {
    await expect(
      discountOf({
        discountValue: '100',
        menuSectionIds: ['dessert'],
        scope: 'item',
      }),
    ).resolves.toBe(90);
  });

  it('購物車沒有適用品項時拒絕', async () => {
    await expect(
      discountOf({ menuItemIds: ['tea'], scope: 'item' }),
    ).rejects.toMatchObject({ response: { code: 'notApplicable' } });
  });

  it('未達低消門檻時拒絕', async () => {
    await expect(discountOf({ minSubtotal: '220' })).rejects.toMatchObject({
      response: { code: 'minSubtotal' },
    });
  });

  it('不適用此店時拒絕', async () => {
    await expect(
      discountOf({ applicableOrganizationIds: ['other-org'] }),
    ).rejects.toMatchObject({ response: { code: 'notApplicableHere' } });
  });

  it.each([
    ['定額券', { discountType: 'fixed' as const }],
    [
      '有最低消費的百分比券',
      {
        discountType: 'percentage' as const,
        discountValue: '10',
        minSubtotal: '100',
      },
    ],
  ])('幣別與店家不同的%s拒絕', async (_, coupon) => {
    await expect(applicableOf(coupon, 'JPY')).rejects.toMatchObject({
      response: { code: 'notApplicableHere' },
    });
  });

  it.each([null, '0.00'])(
    '沒有最低消費（%s）的百分比券不看幣別',
    async (minSubtotal) => {
      await expect(
        applicableOf(
          { discountType: 'percentage', discountValue: '10', minSubtotal },
          'JPY',
        ),
      ).resolves.toMatchObject({ discount: 22 });
    },
  );
});

describe('CouponsService.getApplicableCoupon 每行折扣', () => {
  it('整單折扣依各行小計分攤，加總等於折扣', async () => {
    const { itemDiscounts } = await applicableOf({ discountValue: '50' });

    // 130 : 89.5
    expect(itemDiscounts).toEqual([29.61, 20.39]);
  });

  it('指定品項的折扣只落在符合的行', async () => {
    const { itemDiscounts } = await applicableOf({
      discountType: 'percentage',
      discountValue: '50',
      menuSectionIds: ['dessert'],
      scope: 'item',
    });

    expect(itemDiscounts).toEqual([0, 45]);
  });

  describe('每筆最多折幾份', () => {
    it('只折上限內的份數', async () => {
      const { discount, itemDiscounts } = await applicableOf({
        discountValue: '100',
        maxDiscountedQuantity: 1,
        menuItemIds: ['latte'],
        scope: 'item',
      });

      expect(discount).toBe(65);
      expect(itemDiscounts).toEqual([65, 0]);
    });

    it('先折單價最高的份', async () => {
      const { discount, itemDiscounts } = await applicableOf({
        discountType: 'percentage',
        discountValue: '50',
        maxDiscountedQuantity: 1,
        menuSectionIds: ['coffee', 'dessert'],
        scope: 'item',
      });

      // 89.5 × 50% = 44.75
      expect(discount).toBe(45);
      expect(itemDiscounts).toEqual([0, 45]);
    });

    it('高單價的份折完後，剩下的額度落到下一行', async () => {
      const { discount, itemDiscounts } = await applicableOf({
        discountType: 'percentage',
        discountValue: '50',
        maxDiscountedQuantity: 2,
        menuSectionIds: ['coffee', 'dessert'],
        scope: 'item',
      });

      // (89.5 + 65) × 50% = 77.25，依 65 : 89.5 分攤
      expect(discount).toBe(77);
      expect(itemDiscounts).toEqual([32.39, 44.61]);
    });

    it('上限超過符合的份數時照常折', async () => {
      await expect(
        discountOf({
          discountValue: '200',
          maxDiscountedQuantity: 5,
          menuItemIds: ['latte'],
          scope: 'item',
        }),
      ).resolves.toBe(130);
    });
  });

  describe('免費飲品', () => {
    const drink = (
      catalogItemId: string,
      basePrice: string,
      unitPrice: string,
      overrides: Partial<ResolvedOrderItem> = {},
    ) =>
      ({
        basePrice,
        catalogItemId,
        comboMenuSectionIds: null,
        menuSectionIds: [],
        orderQuantity: 1,
        servingTemperatureLevel: 'Hot',
        unitPrice,
        ...overrides,
      }) as unknown as ResolvedOrderItem;
    const cake = drink('cake', '150.00', '150.00', {
      servingTemperatureLevel: null,
    });
    const freeDrink = {
      discountType: 'percentage' as const,
      discountValue: '100',
      freeDrink: true,
      maxDiscountedQuantity: 1,
      scope: 'item' as const,
    };

    it('只抵一杯飲品本體的價格，加價照收，不折餐點', async () => {
      const { discount, itemDiscounts } = await applicableOf(freeDrink, 'TWD', [
        cake,
        drink('latte', '100.00', '135.00', { orderQuantity: 2 }),
      ]);

      expect(discount).toBe(100);
      expect(itemDiscounts).toEqual([0, 100]);
    });

    it('取本體價格最高的那杯，不看加價後的單價', async () => {
      const { itemDiscounts } = await applicableOf(freeDrink, 'TWD', [
        drink('tea', '60.00', '160.00'),
        drink('latte', '100.00', '100.00'),
      ]);

      expect(itemDiscounts).toEqual([0, 100]);
    });

    it('自備杯已折 5 元時不會折成負的', async () => {
      const { discount } = await applicableOf(freeDrink, 'TWD', [
        drink('latte', '100.00', '95.00'),
      ]);

      expect(discount).toBe(95);
    });

    it('沒有單點飲品時拒絕，套餐不算', async () => {
      await expect(
        applicableOf(freeDrink, 'TWD', [
          cake,
          drink('combo', '300.00', '300.00', { comboMenuSectionIds: [] }),
        ]),
      ).rejects.toMatchObject({ response: { code: 'notApplicable' } });
    });
  });

  describe('同單需含分類', () => {
    const line = (
      catalogItemId: string,
      menuSectionIds: string[],
      unitPrice: string,
      orderQuantity = 1,
    ) =>
      ({
        catalogItemId,
        menuSectionIds,
        orderQuantity,
        unitPrice,
      }) as ResolvedOrderItem;
    const latte = line('latte', ['coffee', 'drinks'], '60.00');
    const cake = line('cake', ['dessert'], '90.00');
    const tart = line('tart', ['dessert'], '70.00');
    const birthdayGift = {
      discountType: 'percentage' as const,
      discountValue: '100',
      maxDiscountedQuantity: 1,
      menuSectionIds: ['dessert'],
      requiredMenuSectionIds: ['drinks'],
      scope: 'item' as const,
    };

    it('有指定分類的品項時照常折', async () => {
      const { discount, itemDiscounts } = await applicableOf(
        birthdayGift,
        'TWD',
        [latte, cake],
      );

      expect(discount).toBe(90);
      expect(itemDiscounts).toEqual([0, 90]);
    });

    it('沒折到的份都不屬於指定分類時拒絕', async () => {
      await expect(
        applicableOf(birthdayGift, 'TWD', [cake, tart]),
      ).rejects.toMatchObject({ response: { code: 'requiredSectionMissing' } });
    });

    it('被折的那份不算進指定分類', async () => {
      await expect(
        applicableOf(
          { ...birthdayGift, requiredMenuSectionIds: ['dessert'] },
          'TWD',
          [cake],
        ),
      ).rejects.toMatchObject({ response: { code: 'requiredSectionMissing' } });
    });

    it('套餐裡的飲品算有點飲品，套餐裡的甜點不折', async () => {
      const combo = {
        ...line('combo', ['combos'], '300.00'),
        comboMenuSectionIds: ['coffee', 'drinks', 'dessert'],
      };

      await expect(
        applicableOf(birthdayGift, 'TWD', [combo, tart]),
      ).resolves.toMatchObject({ discount: 70, itemDiscounts: [0, 70] });
      await expect(
        applicableOf(birthdayGift, 'TWD', [combo]),
      ).rejects.toMatchObject({ response: { code: 'notApplicable' } });
    });

    it('放在同分類的套餐不當成免費的那份，指定套餐本身時照折', async () => {
      const combo = {
        ...line('combo', ['dessert'], '260.00'),
        comboMenuSectionIds: [],
      };

      await expect(
        applicableOf(birthdayGift, 'TWD', [latte, cake, combo]),
      ).resolves.toMatchObject({ discount: 90, itemDiscounts: [0, 90, 0] });
      await expect(
        applicableOf({ ...birthdayGift, menuItemIds: ['combo'] }, 'TWD', [
          latte,
          combo,
        ]),
      ).resolves.toMatchObject({ discount: 260 });
      await expect(
        applicableOf({ ...birthdayGift, requiredMenuSectionIds: null }, 'TWD', [
          combo,
        ]),
      ).resolves.toMatchObject({ discount: 260 });
    });

    it('同一行沒折到的份也算', async () => {
      await expect(
        applicableOf(
          { ...birthdayGift, requiredMenuSectionIds: ['dessert'] },
          'TWD',
          [line('cake', ['dessert'], '90.00', 2)],
        ),
      ).resolves.toMatchObject({ discount: 90 });
    });

    it.each([null, []])('需含分類為 %j 時不檢查', async (required) => {
      await expect(
        applicableOf(
          { ...birthdayGift, requiredMenuSectionIds: required },
          'TWD',
          [cake],
        ),
      ).resolves.toMatchObject({ discount: 90 });
    });
  });
});

describe('CouponsService.inferItemDiscounts 舊訂單推算每行折扣', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG_ID],
    );
    await db
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG_ID, name: { en: 'Menu' } });
    await seedStoreMenu(db as unknown as DrizzleDB, {
      sections: [
        { id: 'drinks', menuId: 'menu', name: { en: 'Drinks' } },
        {
          id: 'coffee',
          menuId: 'menu',
          name: { en: 'Coffee' },
          parentCatalogSectionId: 'drinks',
        },
        { id: 'dessert', menuId: 'menu', name: { en: 'Dessert' } },
      ],
      items: [
        {
          id: 'latte',
          menuId: 'menu',
          catalogSectionId: 'coffee',
          name: { en: 'Latte' },
        },
        {
          id: 'cake',
          menuId: 'menu',
          catalogSectionId: 'dessert',
          name: { en: 'Cake' },
        },
      ],
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate audit_log, coupon cascade');
  });

  const seedCoupon = async (values: Partial<Coupon> = {}) => {
    await db.insert(coupon).values({
      code: 'CODE',
      createdAt: daysAgo(30),
      discountType: 'percentage',
      discountValue: '50',
      id: 'coupon',
      menuItemIds: ['latte'],
      scope: 'item',
      ...values,
    });
    await audit('coupon', 'coupon', daysAgo(30), { code: {} });
  };

  const audit = (
    resource: 'catalogItem' | 'catalogSection' | 'coupon',
    resourceId: string,
    createdAt: Date,
    changes: Record<string, unknown>,
  ) =>
    db.insert(auditLog).values({
      action: 'update',
      actorEmail: 'admin@example.com',
      actorName: 'admin',
      changes: Object.fromEntries(
        Object.keys(changes).map((key) => [key, { after: 1, before: 0 }]),
      ),
      createdAt,
      id: `${resource}-${resourceId}-${createdAt.getTime()}`,
      resource,
      resourceId,
    });

  const placed = (values: { createdAt?: Date; discount?: string } = {}) => ({
    createdAt: daysAgo(10),
    discount: '65.00',
    discountCode: 'code',
    items: [
      {
        discount: null,
        id: 'line-latte',
        catalogItemId: 'latte' as string | null,
        menuItemName: '拿鐵',
        orderQuantity: 2,
        unitPrice: '65.00',
      },
      {
        discount: null,
        id: 'line-cake',
        catalogItemId: 'cake' as string | null,
        menuItemName: '蛋糕',
        orderQuantity: 1,
        unitPrice: '90.00',
      },
    ],
    sellerId: ORG_ID,
    ...values,
  });

  it('只折指定品項且券沒改過時推回每行折扣，只退沒折扣的品項就全額退', async () => {
    await seedCoupon();
    await audit('coupon', 'coupon', daysAgo(5), { usedCount: {} });

    const order = placed();
    const inferred = await service.inferItemDiscounts(order);
    expect(inferred).toEqual([65, 0]);

    const plan = buildRefundPlan(
      {
        items: order.items.map((item, index) => ({
          ...item,
          discount: inferred![index].toFixed(2),
        })),
        total: '155.00',
      },
      [],
      [{ orderItemId: 'line-cake', quantity: 1 }],
    );
    expect(plan).toMatchObject({ allocatedDiscount: 0, amount: 90 });
  });

  it.each([
    'applicableOrganizationIds',
    'code',
    'discountType',
    'discountValue',
    'maxDiscountedQuantity',
    'menuItemIds',
    'menuSectionIds',
    'requiredMenuSectionIds',
    'scope',
  ])('下單後改過券的 %s 就不推算', async (column) => {
    await seedCoupon();
    await audit('coupon', 'coupon', daysAgo(5), { [column]: {} });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  it('有最多折幾份時只推回折到的份數', async () => {
    await seedCoupon({ discountValue: '100', maxDiscountedQuantity: 1 });

    await expect(service.inferItemDiscounts(placed())).resolves.toEqual([
      65, 0,
    ]);
  });

  it('券在下單前一刻改過也不推算，因為下單時讀券早於訂單建立', async () => {
    await seedCoupon();
    const order = placed();
    await audit(
      'coupon',
      'coupon',
      new Date(order.createdAt.getTime() - 30_000),
      { menuItemIds: {} },
    );

    await expect(service.inferItemDiscounts(order)).resolves.toBeNull();
  });

  it('券不適用這間店就不推算', async () => {
    await seedCoupon({ applicableOrganizationIds: ['other-store'] });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  it('下單前的修改不影響推算', async () => {
    await seedCoupon();
    await audit('coupon', 'coupon', daysAgo(20), { menuItemIds: {} });

    await expect(service.inferItemDiscounts(placed())).resolves.toEqual([
      65, 0,
    ]);
  });

  it('同碼的券建立在下單之後就不推算', async () => {
    await seedCoupon({ createdAt: daysAgo(5) });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  it('下單時券的異動還沒有稽核紀錄就不推算', async () => {
    await seedCoupon();
    await client.exec('truncate audit_log');
    await audit('coupon', 'coupon', daysAgo(5), { usedCount: {} });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  const auditMenuTree = async () => {
    await audit('catalogItem', 'cake', daysAgo(30), { name: {} });
    await audit('catalogSection', 'dessert', daysAgo(30), { name: {} });
  };

  it('依分類適用時用目前的分類樹推算，含上層分類', async () => {
    await seedCoupon({ menuItemIds: null, menuSectionIds: ['drinks'] });
    await auditMenuTree();
    await audit('catalogItem', 'latte', daysAgo(5), { name: {} });

    await expect(service.inferItemDiscounts(placed())).resolves.toEqual([
      65, 0,
    ]);
  });

  it('與訂單無關的品項、分類與其他券在下單後的異動不影響推算', async () => {
    await seedCoupon({ menuItemIds: null, menuSectionIds: ['drinks'] });
    await auditMenuTree();
    await audit('coupon', 'other-coupon', daysAgo(5), { menuItemIds: {} });
    await audit('catalogItem', 'other-item', daysAgo(5), {
      catalogSectionId: {},
    });
    await audit('catalogSection', 'other-section', daysAgo(5), {
      parentCatalogSectionId: {},
    });

    await expect(service.inferItemDiscounts(placed())).resolves.toEqual([
      65, 0,
    ]);
  });

  it('下單時分類的稽核還沒開始就不推算', async () => {
    await seedCoupon({ menuItemIds: null, menuSectionIds: ['drinks'] });
    await audit('catalogItem', 'cake', daysAgo(30), { name: {} });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  it('目錄品項在下單後換過分類就不推算', async () => {
    await seedCoupon({ menuItemIds: null, menuSectionIds: ['drinks'] });
    await auditMenuTree();
    await audit('catalogItem', 'latte', daysAgo(5), { catalogSectionId: {} });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  it('目錄分類在下單後換過上層就不推算', async () => {
    await seedCoupon({ menuItemIds: null, menuSectionIds: ['drinks'] });
    await auditMenuTree();
    await audit('catalogSection', 'coffee', daysAgo(5), {
      parentCatalogSectionId: {},
    });

    await expect(service.inferItemDiscounts(placed())).resolves.toBeNull();
  });

  it('需含分類時依目前的分類樹推算，含上層分類', async () => {
    await seedCoupon({
      discountValue: '100',
      maxDiscountedQuantity: 1,
      menuItemIds: ['cake'],
      requiredMenuSectionIds: ['drinks'],
    });
    await auditMenuTree();

    await expect(
      service.inferItemDiscounts(placed({ discount: '90.00' })),
    ).resolves.toEqual([0, 90]);
  });

  it('沒折到的份都不屬於需含分類就不推算', async () => {
    await seedCoupon({
      discountValue: '100',
      maxDiscountedQuantity: 1,
      menuItemIds: ['cake'],
      requiredMenuSectionIds: ['dessert'],
    });
    await auditMenuTree();

    await expect(
      service.inferItemDiscounts(placed({ discount: '90.00' })),
    ).resolves.toBeNull();
  });

  it('品項已不存在就不推算分類', async () => {
    await seedCoupon({ menuItemIds: null, menuSectionIds: ['drinks'] });
    await auditMenuTree();
    const order = placed();
    order.items[0].catalogItemId = 'gone';

    await expect(service.inferItemDiscounts(order)).resolves.toBeNull();
  });

  it('舊訂單的品項沒有目錄品項 id 就不推算指定品項的券', async () => {
    await seedCoupon();
    const order = placed();
    order.items[1].catalogItemId = null;

    await expect(service.inferItemDiscounts(order)).resolves.toBeNull();
  });

  it('重算的折扣與訂單折扣不符就不推算', async () => {
    await seedCoupon();

    await expect(
      service.inferItemDiscounts(placed({ discount: '60.00' })),
    ).resolves.toBeNull();
  });

  it('全單券依各行原價分攤', async () => {
    await seedCoupon({
      discountType: 'fixed',
      discountValue: '50',
      menuItemIds: null,
      scope: 'order',
    });

    await expect(
      service.inferItemDiscounts(placed({ discount: '50.00' })),
    ).resolves.toEqual([29.55, 20.45]);
  });

  it('超過異動紀錄保留期的訂單不推算', async () => {
    await seedCoupon({ createdAt: daysAgo(500) });
    await audit('coupon', 'coupon', daysAgo(500), { code: {} });

    await expect(
      service.inferItemDiscounts(placed({ createdAt: daysAgo(400) })),
    ).resolves.toBeNull();
  });

  it('已記錄每行折扣的新訂單不推算', async () => {
    await seedCoupon();
    const order = placed();
    const items = order.items.map((item) => ({ ...item, discount: '0.00' }));

    await expect(
      service.inferItemDiscounts({ ...order, items }),
    ).resolves.toBeNull();
  });
});

describe('CouponsService.grant 券狀態', () => {
  const grantOf = (found: Partial<Coupon>, organizationId?: string) => {
    const db = {
      query: {
        coupon: { findFirst: vi.fn().mockResolvedValue(found) },
        user: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    };
    const service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );
    return service.grant(
      'coupon',
      'member@example.com',
      'admin',
      organizationId,
    );
  };

  it('停用的券不能發放', async () => {
    await expect(
      grantOf({ ...baseCoupon, isActive: false }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'grantInactive' },
    });
  });

  it('已過期的券不能發放', async () => {
    await expect(
      grantOf({ ...baseCoupon, validThrough: new Date(Date.now() - 1000) }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'grantExpired' },
    });
  });

  it('別家門市的券先回 403，不透露券的狀態', async () => {
    await expect(
      grantOf(
        {
          ...baseCoupon,
          applicableOrganizationIds: ['other'],
          isActive: false,
        },
        ORG_ID,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    ['尚未開始的券', { validFrom: new Date(Date.now() + 86_400_000) }],
    ['點數兌換券', { pointsCost: 100 }],
  ])('%s可以發放', async (_, overrides) => {
    await expect(
      grantOf({ ...baseCoupon, ...overrides }),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'memberNotFound' },
    });
  });
});
