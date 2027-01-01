import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { DAY_MS } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';

import { MyVouchersService } from './my-vouchers.service.js';

describe('「我的券」還沒看過的券', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let coupons: CouponsService;
  let vouchers: MyVouchersService;

  const fromNow = (days: number) => new Date(Date.now() + days * DAY_MS);

  const addVoucher = async (
    id: string,
    voucher: Partial<typeof userCoupon.$inferInsert> = {},
    values: Partial<typeof coupon.$inferInsert> = {},
  ) => {
    await db.insert(coupon).values({
      code: id,
      discountType: 'fixed',
      discountValue: '50',
      id,
      ...values,
    });
    await db.insert(userCoupon).values({
      couponId: id,
      id,
      source: 'granted',
      userId: 'member',
      ...voucher,
    });
  };

  const viewedAt = (vouchersViewedAt: Date | null) =>
    db.update(user).set({ vouchersViewedAt }).where(eq(user.id, 'member'));

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    coupons = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );
    vouchers = new MyVouchersService(db as unknown as DrizzleDB, coupons);
    await client.query(
      `insert into "user" (id, name, email, first_name) values ('member', 'member', 'member@example.com', 'member'), ('other', 'other', 'other@example.com', 'other')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate user_coupon, coupon cascade');
    await viewedAt(null);
  });

  it('沒看過時算全部能用的券，同時是新券又快到期只算一次', async () => {
    await addVoucher('endless');
    await addVoucher('soon', { expiresAt: fromNow(3) });

    await expect(vouchers.findUnseen('member')).resolves.toEqual({
      expiringSoonCount: 1,
      newCount: 1,
    });
  });

  it('不算用過、過期、停用與別人的券', async () => {
    await addVoucher('used', { usedAt: new Date() });
    await addVoucher('expired', { expiresAt: fromNow(-1) });
    await addVoucher('ended', {}, { validThrough: fromNow(-1) });
    await addVoucher('disabled', {}, { isActive: false });
    await addVoucher('others', { userId: 'other' });

    await expect(vouchers.findUnseen('member')).resolves.toEqual({
      expiringSoonCount: 0,
      newCount: 0,
    });
  });

  it('看過後歸零，之後拿到新券才再算', async () => {
    await addVoucher('old', { createdAt: fromNow(-1), expiresAt: fromNow(3) });
    await vouchers.markViewed('member', new Date());
    await expect(vouchers.findUnseen('member')).resolves.toEqual({
      expiringSoonCount: 0,
      newCount: 0,
    });

    await addVoucher('new', { createdAt: fromNow(1) });
    await expect(vouchers.findUnseen('member')).resolves.toEqual({
      expiringSoonCount: 0,
      newCount: 1,
    });
  });

  it.each([
    ['會員自己的到期日', { expiresAt: fromNow(6) }, {}],
    ['優惠券的使用期限', {}, { validThrough: fromNow(6) }],
  ])(
    '看過之後才進入 7 天內到期（%s）會再算一次',
    async (_, voucher, values) => {
      await addVoucher('v', { createdAt: fromNow(-30), ...voucher }, values);

      await viewedAt(fromNow(-2));
      await expect(vouchers.findUnseen('member')).resolves.toEqual({
        expiringSoonCount: 1,
        newCount: 0,
      });
      await viewedAt(fromNow(-0.5));
      await expect(vouchers.findUnseen('member')).resolves.toEqual({
        expiringSoonCount: 0,
        newCount: 0,
      });
    },
  );

  it('查看時間以畫面讀取資料時為準，不會倒退，也不會超過現在', async () => {
    await addVoucher('v', { createdAt: fromNow(-1) });

    await vouchers.markViewed('member', fromNow(-2));
    await expect(vouchers.findUnseen('member')).resolves.toMatchObject({
      newCount: 1,
    });

    await vouchers.markViewed('member', fromNow(5));
    await vouchers.markViewed('member', fromNow(-2));
    await expect(vouchers.findUnseen('member')).resolves.toMatchObject({
      newCount: 0,
    });

    await addVoucher('later', { createdAt: fromNow(1) });
    await expect(vouchers.findUnseen('member')).resolves.toMatchObject({
      newCount: 1,
    });
  });

  it('寄杯與餐券發好後一次購買算 1，用完、退掉或看過就不算', async () => {
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "order" (id, seller_id, user_id, mode, order_number, order_status, customer, locale, order_date, payment_method, subtotal)
        select id, 'org', owner, 'pickup', id, 'OrderDelivered', '{}', 'zh-TW', now(), 'Credit', 300
        from (values ('fresh', 'member'), ('issuing', 'member'), ('spent', 'member'), ('others', 'other')) as v (id, owner);
      insert into prepaid_purchase (order_id, gift_quantity, issued_at) values
        ('fresh', 1, now()), ('issuing', 0, null), ('spent', 0, now()), ('others', 0, now());
      insert into prepaid_ticket (id, order_id, type, status) values
        ('f1', 'fresh', 'paid', 'unused'), ('f2', 'fresh', 'gift', 'unused'),
        ('s1', 'spent', 'paid', 'refunded'), ('o1', 'others', 'paid', 'unused');
    `);

    await expect(vouchers.findUnseen('member')).resolves.toEqual({
      expiringSoonCount: 0,
      newCount: 1,
    });
    await vouchers.markViewed('member', fromNow(1));
    await expect(vouchers.findUnseen('member')).resolves.toMatchObject({
      newCount: 0,
    });
  });

  it('付款達標但還沒發的滿額券也會算，而且只發一次', async () => {
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('spend', 'Biru', 'spend', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "order" (id, seller_id, user_id, mode, order_number, order_status, customer, locale, order_date, payment_date, payment_method, subtotal)
        values ('spend', 'spend', 'member', 'pickup', 'spend', 'OrderProcessing', '{}', 'zh-TW', now(), now(), 'Credit', 300);
      insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
        values ('spend', 'spend', 'latte', 'latte', 1, 300);
    `);
    await db.insert(coupon).values({
      code: 'SPEND',
      discountType: 'fixed',
      discountValue: '50',
      id: 'spend',
      issueMinSpend: '300',
      issueTrigger: 'spend',
      validFrom: fromNow(-1),
    });

    for (const _ of [1, 2])
      await expect(vouchers.findUnseen('member')).resolves.toEqual({
        expiringSoonCount: 0,
        newCount: 1,
      });
  });

  it('錢包先列快到期的，沒有期限的排最後，並標示新券與快到期', async () => {
    const createdAt = fromNow(-10);
    await viewedAt(fromNow(-5));
    await addVoucher('endless', { createdAt });
    await addVoucher('later', { expiresAt: fromNow(30) });
    await addVoucher('soon', { createdAt, expiresAt: fromNow(3) });
    await addVoucher('ending', { createdAt }, { validThrough: fromNow(1) });

    const mine = await coupons.getAllMine('member');

    expect(
      mine.map(({ id, isExpiringSoon, isNew }) => [id, isExpiringSoon, isNew]),
    ).toEqual([
      ['ending', true, false],
      ['soon', true, false],
      ['later', false, true],
      ['endless', false, false],
    ]);
  });
});
