import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { IngredientPriceHistoryService } from '../inventory/ingredient-price-history.service.js';
import { InventoryTransactionsService } from '../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import type { CreateOrderDto } from '../orders/dto/create-order.dto.js';
import { orderAccessToken } from '../orders/order-access-token.js';
import { OrderFiringService } from '../orders/order-firing.service.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';
import { issueOrderQrSession } from '../orders/order-qr-token.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { PrepEstimateService } from '../orders/prep-estimate.service.js';
import { PointsService } from '../points/points.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import { MemberBarcodesService } from './member-barcodes.service.js';
import { TabletMemberBenefitsService } from './tablet-member-benefits.service.js';

const SLUG = 'biru';
const ADDRESS = `'TW', '桃園市', '大園區', '中正東路一段', '24/7'`;

const tablet: PairedTablet = {
  id: 'tablet',
  name: '點餐平板',
  purpose: 'order',
  organizationId: 'org',
  organizationSlug: SLUG,
  organizationName: 'Biru',
};

const latte = (quantity = 1) =>
  ({
    addOns: [],
    menuItemId: 'latte',
    modifiers: {},
    quantity,
  }) as unknown as NonNullable<CreateOrderDto['items']>[number];

const rejectsWith = (code: string) => ({ status: 400, response: { code } });

describe('平板以會員身分下單（PGlite）', () => {
  let client: PGlite;
  let barcodes: MemberBarcodesService;
  let benefits: TabletMemberBenefitsService;
  let coupons: CouponsService;
  let orders: OrdersService;

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    const events = new EventEmitter2();
    const pricing = new OrderPricingService(db);
    const points = new PointsService(db, {} as never, {} as never);
    const prepEstimate = new PrepEstimateService(db);
    coupons = new CouponsService(db, pricing);
    orders = new OrdersService(
      db,
      coupons,
      new InventoryTransactionsService(
        db,
        events,
        new IngredientPriceHistoryService(db),
      ),
      pricing,
      new OrderQrService(db),
      events,
      new MenuStockService(db, events),
      prepEstimate,
      points,
      new OrderFiringService(db, events, prepEstimate),
    );
    barcodes = new MemberBarcodesService(db, events);
    benefits = new TabletMemberBenefitsService(db, coupons, points);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate "order", menu, catalog_item, coupon, promotion, organization, "user" cascade;
      insert into "user" (id, name, first_name, email, email_verified) values
        ('amy', '王小美', '小美', 'amy@example.com', true),
        ('bo', 'Bo', 'Bo', 'bo@example.com', false);
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', 'Biru', '${SLUG}', now(), ${ADDRESS}),
        ('other', 'Other', 'other', now(), ${ADDRESS});
      insert into organization_qr_secret (organization_id, secret) values ('org', 'qr-secret');
      ${diningTablesSql('org', 8)}
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
      insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
      insert into tablet_device (id, organization_id, name, purpose) values
        ('tablet', 'org', '點餐平板', 'order'),
        ('tablet-2', 'org', '點餐平板二', 'order');
      insert into coupon (id, code, discount_type, discount_value, is_claimable, points_cost, applicable_organization_ids) values
        ('wallet', 'WALLET', 'fixed', 30, true, null, null),
        ('redeemable', 'REDEEM', 'fixed', 10, false, 15, null),
        ('elsewhere', 'ELSEWHERE', 'fixed', 10, false, 5, '{other}');
      insert into user_coupon (id, coupon_id, source, user_id) values ('amy-wallet', 'wallet', 'claimed', 'amy');
      insert into point_transaction (id, organization_id, user_id, points, remaining_points, type) values ('amy-points', 'org', 'amy', 20, 20, 'earn');
    `);
  });

  const cart = (quantity = 1) => ({
    items: [latte(quantity)],
    mode: 'counter' as const,
  });

  const grantFor = async (userId: string, quantity = 1) => {
    const { token } = await barcodes.issue(userId);
    return (await barcodes.redeem(tablet, { ...cart(quantity), token })).id;
  };

  const placeOrder = (
    dto: Partial<CreateOrderDto> = {},
    from: PairedTablet | null = tablet,
    idempotencyKey: string | null = null,
    qrSession?: string,
  ) =>
    orders.createOrder(
      SLUG,
      {
        ...cart(),
        customer: { name: '客人', telephone: '+886912345678' },
        invoice: {
          type: 'personal',
          carrierType: 'mobile',
          carrierNum: '/ABC1234',
        },
        payment: 'Cash',
        ...dto,
      } as CreateOrderDto,
      null,
      'zh-TW',
      idempotencyKey,
      qrSession,
      undefined,
      from,
    );

  const orderRows = async () =>
    (
      await client.query(
        'select user_id, coupon_id, total from "order" order by created_at',
      )
    ).rows;

  it('以會員的錢包優惠券下單，訂單記在會員名下，授權用掉', async () => {
    const memberGrantId = await grantFor('amy');

    await expect(
      coupons.validate(
        SLUG,
        { ...cart(), code: 'WALLET', memberGrantId },
        null,
        tablet,
      ),
    ).resolves.toMatchObject({ discount: '30.00', total: '70.00' });
    await expect(
      placeOrder({
        discountCode: 'WALLET',
        expectedTotal: '100.00',
        memberGrantId,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'orderTotalChanged' },
    });
    await placeOrder({
      discountCode: 'WALLET',
      expectedTotal: '70.00',
      memberGrantId,
    });

    expect(await orderRows()).toEqual([
      { user_id: 'amy', coupon_id: 'wallet', total: '70.00' },
    ]);
    await expect(placeOrder({ memberGrantId })).rejects.toMatchObject(
      rejectsWith('tabletMemberGrantInvalid'),
    );
  });

  it('預設選用會員的新客優惠，出餐後不再列出也不能用', async () => {
    await client.exec(
      `insert into coupon (id, code, discount_type, discount_value, is_public, new_customer_only) values ('welcome', 'WELCOME', 'fixed', 40, true, true)`,
    );
    const suggest = (
      memberGrantId?: string,
      from: PairedTablet | null = tablet,
    ) =>
      coupons.suggestNewCustomerOffer(
        SLUG,
        { ...cart(), memberGrantId },
        null,
        from,
      );
    const memberGrantId = await grantFor('amy');

    await expect(suggest(memberGrantId)).resolves.toEqual({ code: 'WELCOME' });
    await expect(suggest()).resolves.toEqual({ code: null });
    await expect(suggest(memberGrantId, null)).rejects.toMatchObject(
      rejectsWith('tabletMemberGrantInvalid'),
    );

    await placeOrder({ discountCode: 'WELCOME', memberGrantId });
    await client.exec(`update "order" set order_status = 'OrderDelivered'`);
    const nextGrantId = await grantFor('amy');

    await expect(suggest(nextGrantId)).resolves.toEqual({ code: null });
    const { coupons: listed } = await benefits.find(tablet, nextGrantId);
    expect(listed.map(({ code }) => code)).toEqual(['WALLET']);
    await expect(
      placeOrder({ discountCode: 'WELCOME', memberGrantId: nextGrantId }),
    ).rejects.toMatchObject(rejectsWith('firstPurchaseCompleted'));
  });

  it('核銷後試算和送單都用會員價，沒帶授權的試算是訪客價', async () => {
    await client.exec(`
      insert into promotion (id, name, discount_type, discount_value, is_member_only, catalog_item_ids, catalog_section_ids) values
        ('member-price', '{"zh-TW":"會員 8 折"}', 'percentage', 20, true, '{latte}', '{}');
    `);
    const memberGrantId = await grantFor('amy');
    const quote = (
      dto: { memberGrantId?: string; quantity?: number } = {},
      from: PairedTablet | null = tablet,
    ) =>
      orders.quote(
        SLUG,
        { ...cart(dto.quantity), memberGrantId: dto.memberGrantId },
        null,
        from,
      );

    await expect(quote()).resolves.toMatchObject({ total: '100.00' });
    await expect(quote({ memberGrantId })).resolves.toMatchObject({
      total: '80.00',
    });
    await expect(quote({ memberGrantId, quantity: 2 })).rejects.toMatchObject(
      rejectsWith('tabletMemberGrantCartChanged'),
    );
    await expect(quote({ memberGrantId }, null)).rejects.toMatchObject(
      rejectsWith('tabletMemberGrantInvalid'),
    );

    await placeOrder({ memberGrantId });
    expect(await orderRows()).toEqual([
      { user_id: 'amy', coupon_id: null, total: '80.00' },
    ]);
  });

  it('同一份授權同時送兩張單只成立一張', async () => {
    const memberGrantId = await grantFor('amy');

    const results = await Promise.allSettled([
      placeOrder({ memberGrantId }),
      placeOrder({ memberGrantId }),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(await orderRows()).toHaveLength(1);
  });

  it('同一把冪等鍵重送時回傳原訂單，不要求授權仍可用', async () => {
    const memberGrantId = await grantFor('amy');

    const first = await placeOrder({ memberGrantId }, tablet, 'key');
    const second = await placeOrder({ memberGrantId }, tablet, 'key');

    expect(second.id).toBe(first.id);
  });

  it('訂單沒有成立時授權仍可再用', async () => {
    const memberGrantId = await grantFor('amy');
    await client.exec(
      `update offer set inventory_level = '{"value":0}' where id = 'latte-offer'`,
    );
    await expect(placeOrder({ memberGrantId })).rejects.toBeDefined();
    await client.exec(
      `update offer set inventory_level = null where id = 'latte-offer'`,
    );

    await expect(placeOrder({ memberGrantId })).resolves.toBeDefined();
  });

  it('購物車改動後不能用，換回原本的內容就能用', async () => {
    const memberGrantId = await grantFor('amy');

    for (const changed of [
      { items: [latte(2)] },
      { mode: 'dineIn' as const, tableNumber: 1, partySize: 1 },
    ])
      await expect(
        placeOrder({ ...changed, memberGrantId }),
      ).rejects.toMatchObject(rejectsWith('tabletMemberGrantCartChanged'));
    await expect(placeOrder({ memberGrantId })).resolves.toBeDefined();
  });

  it.each([
    ['別台平板', { ...tablet, id: 'tablet-2' }, ''],
    [
      '過期的授權',
      tablet,
      `update tablet_member_grant set expires_at = now() - interval '1 minute'`,
    ],
    [
      '核銷後被停權的會員',
      tablet,
      `update "user" set banned = true where id = 'amy'`,
    ],
  ])('%s不能下單、驗證優惠券或查詢優惠', async (_, from, change) => {
    const memberGrantId = await grantFor('amy');
    if (change) await client.exec(change);
    const invalid = rejectsWith('tabletMemberGrantInvalid');

    await expect(placeOrder({ memberGrantId }, from)).rejects.toMatchObject(
      invalid,
    );
    await expect(
      coupons.validate(
        SLUG,
        { ...cart(), code: 'WALLET', memberGrantId },
        null,
        from,
      ),
    ).rejects.toMatchObject(invalid);
    await expect(benefits.find(from, memberGrantId)).rejects.toMatchObject(
      invalid,
    );
  });

  it('不是平板時不接受會員授權', async () => {
    const memberGrantId = await grantFor('amy');

    await expect(
      coupons.validate(
        SLUG,
        { ...cart(), code: 'WALLET', memberGrantId },
        'amy',
        null,
      ),
    ).rejects.toMatchObject(rejectsWith('tabletMemberGrantInvalid'));
  });

  it('列出這間門市可用的優惠券與點數，兌換後可立刻折抵', async () => {
    const memberGrantId = await grantFor('amy');

    const before = await benefits.find(tablet, memberGrantId);
    expect(before.coupons.map(({ code }) => code)).toEqual(['WALLET']);
    expect(before.pointsBalance).toBe(20);
    expect(before.redeemableCoupons).toMatchObject([
      { id: 'redeemable', pointsCost: 15 },
    ]);

    await expect(
      benefits.redeemPoints(tablet, memberGrantId, { couponId: 'elsewhere' }),
    ).rejects.toMatchObject(rejectsWith('notRedeemable'));
    await benefits.redeemPoints(tablet, memberGrantId, {
      couponId: 'redeemable',
      pointsCost: 15,
    });

    const after = await benefits.find(tablet, memberGrantId);
    expect(after.coupons.map(({ code }) => code).sort()).toEqual([
      'REDEEM',
      'WALLET',
    ]);
    expect(after.pointsBalance).toBe(5);
    await placeOrder({ discountCode: 'REDEEM', memberGrantId });
    expect(await orderRows()).toEqual([
      { user_id: 'amy', coupon_id: 'redeemable', total: '90.00' },
    ]);
  });

  describe('只填 email 累積點數', () => {
    const withEmail = (email: string) => ({
      customer: { name: '客人', email },
    });

    it('已驗證會員的 email 不分大小寫都記在會員名下', async () => {
      await placeOrder(withEmail('Amy@Example.com'));

      expect(await orderRows()).toMatchObject([{ user_id: 'amy' }]);
    });

    it.each([
      ['未驗證的會員', 'bo@example.com', ''],
      ['不是會員', 'nobody@example.com', ''],
      [
        '停權的會員',
        'amy@example.com',
        `update "user" set banned = true where id = 'amy'`,
      ],
    ])('%s不記在任何人名下', async (_, email, change) => {
      if (change) await client.exec(change);

      await placeOrder(withEmail(email));

      expect(await orderRows()).toMatchObject([{ user_id: null }]);
    });

    it('平板看到的內容和不是會員時一樣，也不能用會員的優惠券', async () => {
      const visible = async (email: string) => {
        const created = await placeOrder(withEmail(email));
        const shown = await orders.getOrder(
          SLUG,
          created.id,
          null,
          orderAccessToken(created.id),
        );
        return [created, shown].map((receipt) => ({
          keys: Object.keys(receipt).sort(),
          expectedPoints: receipt.expectedPoints,
        }));
      };

      expect(await visible('amy@example.com')).toEqual(
        await visible('nobody@example.com'),
      );
      await expect(
        placeOrder({ ...withEmail('amy@example.com'), discountCode: 'WALLET' }),
      ).rejects.toMatchObject(rejectsWith('walletOnly'));
    });

    it('會員在訂單紀錄看得到點數，看不到填單的人的發票資料', async () => {
      const { id } = await placeOrder(withEmail('amy@example.com'));
      const viewer = {
        id: 'amy',
        role: 'user',
        hasTwoFactorSession: false,
      };

      const { data } = await orders.listUserOrders('amy');
      const detail = await orders.getOrder(SLUG, id, viewer, null);

      for (const found of [data[0], detail]) {
        expect(found).toMatchObject({
          id,
          expectedPoints: 2,
          invoice: { carrierNum: null, carrierType: 'mobile', email: null },
        });
        expect(found).not.toHaveProperty('tabletDeviceId');
        expect(found).not.toHaveProperty('userId');
      }
    });
  });

  it('掃 QR code 的訪客填會員的 email 不會記在會員名下', async () => {
    const qrSession = issueOrderQrSession(
      'org',
      'qr-secret',
      'counter',
      null,
    ).value;

    await placeOrder(
      { customer: { name: '客人', email: 'amy@example.com' } },
      null,
      null,
      qrSession,
    );

    expect(await orderRows()).toMatchObject([{ user_id: null }]);
  });
});
