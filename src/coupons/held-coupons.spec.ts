import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

const NOW = new Date('2026-12-24T01:00:00Z');
const PAID_AT = new Date('2026-12-24T00:30:00Z');
const FIRE_AT = new Date('2026-12-24T06:30:00Z');

describe('換來券的預約訂單還能自行取消', () => {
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

  const addOrder = (changes: Partial<typeof order.$inferInsert> = {}) =>
    db.insert(order).values({
      createdAt: PAID_AT,
      customer: { name: '客人' } as typeof order.$inferInsert.customer,
      fireAt: FIRE_AT,
      id: 'reservation',
      mode: 'pickup',
      orderNumber: '1',
      orderStatus: 'OrderProcessing',
      paymentDate: PAID_AT,
      paymentMethod: 'Credit',
      pickupTime: new Date('2026-12-24T07:00:00Z'),
      sellerId: 'org',
      subtotal: '2000',
      userId: 'member',
      ...changes,
    });

  const addGift = (changes: Partial<typeof userCoupon.$inferInsert> = {}) =>
    db.insert(userCoupon).values({
      couponId: 'gift',
      createdAt: new Date(PAID_AT.getTime() + 1000),
      id: 'wallet',
      memberTier: 'gold',
      source: 'memberTier',
      userId: 'member',
      ...changes,
    });

  const apply = () =>
    service.getApplicableCoupon('org', 'GIFT', items, 'member');

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as unknown as OrderPricingService,
    );
  }, 60_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await client.exec(
      `truncate "order", user_coupon, coupon, organization, "user" cascade;
       insert into "user" (id, name, email, first_name) values ('member', 'Member', 'member@example.com', 'Member');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    await db.insert(coupon).values({
      code: 'GIFT',
      discountType: 'fixed',
      discountValue: '50',
      id: 'gift',
      issueTrigger: 'memberTier',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('等級禮要等不能取消後才能用，「我的優惠券」標示原因', async () => {
    await addOrder();
    await addGift();

    await expect(apply()).rejects.toMatchObject({
      response: { code: 'heldByOrder' },
    });
    await expect(service.getAvailable('biru', 'member')).resolves.toEqual([]);
    await expect(service.getAllMine('member')).resolves.toMatchObject([
      { heldByOrder: true },
    ]);

    vi.setSystemTime(FIRE_AT.getTime() - 5 * 60 * 1000);

    await expect(apply()).resolves.toMatchObject({ userCouponId: 'wallet' });
    await expect(service.getAllMine('member')).resolves.toMatchObject([
      { heldByOrder: false },
    ]);
  });

  it('滿額券只看換來它的那筆訂單', async () => {
    await addOrder();
    await addGift({ memberTier: null, source: 'spend' });
    await expect(apply()).resolves.toMatchObject({ discount: 50 });

    await db.update(userCoupon).set({ sourceOrderId: 'reservation' });
    await expect(apply()).rejects.toMatchObject({
      response: { code: 'heldByOrder' },
    });
  });

  it('同一張優惠券還有別張能用時，用那一張', async () => {
    await addOrder();
    await addGift();
    await addGift({
      createdAt: new Date('2026-11-01T00:00:00Z'),
      id: 'earlier',
      memberTier: 'silver',
    });

    await expect(apply()).resolves.toMatchObject({ userCouponId: 'earlier' });
  });

  it.each<[string, Partial<typeof order.$inferInsert>]>([
    ['已開始製作', { firedAt: NOW }],
    ['不是預約', { fireAt: null, pickupTime: null }],
    ['付現', { paymentMethod: 'Cash' }],
    ['0 元', { discount: '2000' }],
    ['還沒付款', { orderStatus: 'OrderPaymentDue', paymentDate: null }],
    ['拿到券之後才付款', { paymentDate: NOW }],
    ['別人的訂單', { userId: null }],
  ])('%s的訂單不影響等級禮', async (_, changes) => {
    await addOrder(changes);
    await addGift();

    await expect(apply()).resolves.toMatchObject({ discount: 50 });
  });
});
