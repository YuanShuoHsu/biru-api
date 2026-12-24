import { randomUUID } from 'crypto';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { OrderStatus } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

describe('CouponsService 新客優惠', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CouponsService;

  const items = [
    {
      catalogItemId: 'latte',
      menuSectionIds: [],
      orderQuantity: 1,
      prepaidUnitPrice: null,
      unitPrice: '200.00',
    },
  ] as unknown as ResolvedOrderItem[];

  const addOrder = async ({
    couponId = null,
    orderStatus = 'OrderDelivered',
    prepaidPlanId = null,
    userId = 'member',
  }: {
    couponId?: string | null;
    orderStatus?: OrderStatus;
    prepaidPlanId?: string | null;
    userId?: string;
  } = {}) => {
    const id = randomUUID();
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, coupon_id, prepaid_plan_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', 'org', 200, $3, $4, $5)`,
      [id, orderStatus, userId, couponId, prepaidPlanId],
    );
    return id;
  };

  const refundFully = (orderId: string) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, status, channel, reason_code)
       values ($1, $1, 200, 'full', 'refunded', 'manual', 'other')`,
      [orderId],
    );

  const hold = (couponId: string) =>
    db.insert(userCoupon).values({
      couponId,
      id: `wallet-${couponId}`,
      source: 'claimed',
      userId: 'member',
    });

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {
        resolveOrderItems: () => Promise.resolve(items),
      } as unknown as OrderPricingService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate refund, "order", user_coupon, coupon, organization, "user" cascade;
       insert into "user" (id, name, email, first_name) values
         ('member', 'Member', 'member@example.com', 'Member'),
         ('friend', 'Friend', 'friend@example.com', 'Friend');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    await db.insert(coupon).values([
      {
        code: 'WELCOME',
        discountType: 'fixed',
        discountValue: '50',
        id: 'welcome',
        isClaimable: true,
        isPublic: true,
        newCustomerOnly: true,
      },
      {
        code: 'PARTNER',
        discountType: 'percentage',
        discountValue: '10',
        id: 'partner',
        newCustomerOnly: true,
      },
      {
        code: 'ANYONE',
        discountType: 'fixed',
        discountValue: '80',
        id: 'anyone',
        isPublic: true,
      },
    ]);
  });

  const apply = (code: string, userId: string | null = 'member') =>
    service.getApplicableCoupon('org', code, items, userId);

  const redeem = async (couponId: string, orderId: string) => {
    const found = await db.query.coupon.findFirst({
      where: (table, { eq }) => eq(table.id, couponId),
    });
    return db.transaction((tx) =>
      service.redeem(tx as unknown as DrizzleDB, {
        coupon: found!,
        orderId,
        userCouponId: null,
        userId: 'member',
      }),
    );
  };

  const refusedWith = (code: string) => ({
    response: { code },
    status: 400,
  });

  it('還沒消費過的會員可以用，未登入要先登入', async () => {
    await expect(apply('WELCOME')).resolves.toMatchObject({ discount: 50 });
    await expect(apply('WELCOME', null)).rejects.toMatchObject(
      refusedWith('memberOnly'),
    );
  });

  it('出餐後就不是新客，錢包裡的券也不能用', async () => {
    await hold('welcome');
    await addOrder();

    await expect(apply('WELCOME')).rejects.toMatchObject(
      refusedWith('firstPurchaseCompleted'),
    );
    await expect(apply('PARTNER')).rejects.toMatchObject(
      refusedWith('firstPurchaseCompleted'),
    );
    await expect(apply('ANYONE')).resolves.toMatchObject({ discount: 80 });
  });

  it.each<[string, () => Promise<unknown>]>([
    ['製作中', () => addOrder({ orderStatus: 'OrderProcessing' })],
    ['已取消', () => addOrder({ orderStatus: 'OrderCancelled' })],
    ['別人的', () => addOrder({ userId: 'friend' })],
    ['出餐後全額退款的', async () => refundFully(await addOrder())],
  ])('只有%s訂單時仍是新客', async (_, seed) => {
    await seed();

    await expect(apply('WELCOME')).resolves.toMatchObject({ discount: 50 });
  });

  it('買預購券不算首次消費', async () => {
    await client.exec(`
      insert into catalog_section (id, name) values ('drinks', '{"zh-TW":"飲料"}');
      insert into catalog_item (id, catalog_section_id, name) values ('latte', 'drinks', '{"zh-TW":"拿鐵"}');
      insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 110);
    `);
    await addOrder({ prepaidPlanId: 'plan' });

    await expect(apply('WELCOME')).resolves.toMatchObject({ discount: 50 });
  });

  it('另一張進行中的訂單用過任一新客優惠就不能再用，取消後恢復', async () => {
    const orderId = await addOrder({
      couponId: 'partner',
      orderStatus: 'OrderPaymentDue',
    });
    await expect(apply('WELCOME')).rejects.toMatchObject(
      refusedWith('newCustomerOfferUsed'),
    );

    await client.query(
      `update "order" set order_status = 'OrderCancelled' where id = $1`,
      [orderId],
    );
    await expect(apply('WELCOME')).resolves.toMatchObject({ discount: 50 });
  });

  it('送單時再檢查一次：只略過這張訂單自己', async () => {
    const first = await addOrder({
      couponId: 'welcome',
      orderStatus: 'OrderPaymentDue',
    });
    await expect(redeem('welcome', first)).resolves.toBeUndefined();

    const second = await addOrder({
      couponId: 'partner',
      orderStatus: 'OrderPaymentDue',
    });
    await expect(redeem('partner', second)).rejects.toMatchObject(
      refusedWith('newCustomerOfferUsed'),
    );
  });

  it('不能領取或發放給已完成首次消費的會員', async () => {
    await addOrder();

    await expect(service.claim('welcome', 'member')).rejects.toMatchObject(
      refusedWith('firstPurchaseCompleted'),
    );
    await expect(
      service.grant('partner', 'member@example.com', 'admin'),
    ).rejects.toMatchObject(refusedWith('grantNotNewCustomer'));
    await expect(db.query.userCoupon.findMany()).resolves.toEqual([]);
    await expect(service.claim('welcome', 'friend')).resolves.toMatchObject({
      coupon: { newCustomerOnly: true },
    });
  });

  it('不能用時不列在結帳與可領取清單，我的優惠券保留並說明原因', async () => {
    const available = async (userId: string | null) =>
      (await service.getAvailable('biru', userId)).map((c) => c.id).sort();
    await hold('partner');

    expect(await available(null)).toEqual(['anyone']);
    expect(await available('member')).toEqual(['anyone', 'partner', 'welcome']);
    await expect(service.getAllClaimable('member')).resolves.toHaveLength(1);
    await expect(service.getAllMine('member')).resolves.toMatchObject([
      { newCustomerRefusal: null },
    ]);

    await addOrder();

    expect(await available('member')).toEqual(['anyone']);
    await expect(service.getAllClaimable('member')).resolves.toEqual([]);
    await expect(service.getClaimable('biru', 'member')).resolves.toEqual([]);
    await expect(service.getClaimable('biru', null)).resolves.toHaveLength(1);
    await expect(service.getAllMine('member')).resolves.toMatchObject([
      { newCustomerRefusal: 'firstPurchaseCompleted' },
    ]);
  });

  it('註冊禮限新客時，不發給已完成首次消費的會員', async () => {
    await db.insert(coupon).values({
      code: 'HELLO',
      discountType: 'fixed',
      discountValue: '30',
      id: 'hello',
      issueTrigger: 'signup',
      newCustomerOnly: true,
      validFrom: new Date('2020-01-01'),
    });
    await addOrder();

    await service.issueSignupCoupons('member');
    await service.issueSignupCoupons('friend');

    await expect(db.query.userCoupon.findMany()).resolves.toMatchObject([
      { couponId: 'hello', userId: 'friend' },
    ]);
  });

  it('結帳預設選折最多的新客優惠，不選一般優惠券', async () => {
    const suggest = () =>
      service.suggestNewCustomerOffer(
        'biru',
        { items: [], mode: 'pickup' },
        'member',
      );
    await hold('partner');
    await expect(suggest()).resolves.toEqual({ code: 'WELCOME' });

    await db.update(coupon).set({ minSubtotal: '500' });
    await expect(suggest()).resolves.toEqual({ code: null });

    await db.update(coupon).set({ minSubtotal: null });
    await addOrder();
    await expect(suggest()).resolves.toEqual({ code: null });
  });

  it.each([
    ['點數兌換券', { pointsCost: 10 }],
    ['滿額券', { issueMinSpend: 100, issueTrigger: 'spend' as const }],
  ])('%s不能限首次消費', async (_, terms) => {
    const created = await service.create({
      code: 'LATER',
      discountType: 'fixed',
      discountValue: 10,
      newCustomerOnly: true,
      ...terms,
    });
    expect(created.newCustomerOnly).toBe(false);

    await expect(service.update('welcome', terms)).resolves.toMatchObject({
      newCustomerOnly: false,
    });
  });
});
