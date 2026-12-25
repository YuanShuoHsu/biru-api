import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

describe('CouponsService.getAvailable 每人限用次數', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CouponsService;

  const addOrder = (
    id: string,
    discountCode: string,
    { orderStatus = 'OrderDelivered', sellerId = 'org', userId = 'a' } = {},
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, discount_code)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', $3, 100, $4, $5)`,
      [id, orderStatus, sellerId, userId, discountCode],
    );

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate "order", user_coupon, coupon, organization, "user" cascade;
       insert into "user" (id, name, email, first_name) values
         ('a', 'A', 'a@example.com', 'A'),
         ('b', 'B', 'b@example.com', 'B');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('outside', 'Outside', 'outside', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    await db.insert(coupon).values([
      {
        code: 'ONCE',
        discountType: 'fixed',
        discountValue: '50',
        id: 'once',
        isPublic: true,
        perUserLimit: 1,
      },
      {
        code: 'TWICE',
        discountType: 'fixed',
        discountValue: '50',
        id: 'twice',
        isPublic: true,
        perUserLimit: 2,
      },
      {
        applicableOrganizationIds: ['org', 'other'],
        code: 'SCOPED',
        discountType: 'fixed',
        discountValue: '50',
        id: 'scoped',
        isPublic: true,
        perUserLimit: 1,
      },
      {
        code: 'ANYONE',
        discountType: 'fixed',
        discountValue: '50',
        id: 'anyone',
        isPublic: true,
      },
    ]);
  });

  const availableIds = async (userId: string | null) =>
    (await service.getAvailable('biru', userId)).map((c) => c.id).sort();

  it('會員已用滿次數的公開券不列出', async () => {
    await addOrder('o1', 'once');
    await addOrder('o2', 'TWICE');

    expect(await availableIds('a')).toEqual(['anyone', 'scoped', 'twice']);
    expect(await availableIds('b')).toEqual([
      'anyone',
      'once',
      'scoped',
      'twice',
    ]);
  });

  it('依訂單實際用的券計算，不受改碼或碼被重用影響', async () => {
    await addOrder('o1', 'RENAMED');
    await addOrder('o2', 'ONCE');
    await client.query(
      `update "order" set coupon_id = case id when 'o1' then 'scoped' else 'twice' end`,
    );

    expect(await availableIds('a')).toEqual(['anyone', 'once', 'twice']);
  });

  it('幣別與店家不同的定額券與有最低消費的券不列出', async () => {
    await db.insert(coupon).values([
      {
        code: 'YEN',
        discountCurrency: 'JPY',
        discountType: 'fixed',
        discountValue: '100',
        id: 'yen',
        isPublic: true,
      },
      {
        code: 'YENMIN',
        discountCurrency: 'JPY',
        discountType: 'percentage',
        discountValue: '10',
        id: 'yen-min',
        isPublic: true,
        minSubtotal: '500',
      },
      {
        code: 'YENPCT',
        discountCurrency: 'JPY',
        discountType: 'percentage',
        discountValue: '10',
        id: 'yen-pct',
        isPublic: true,
      },
      {
        code: 'YENZERO',
        discountCurrency: 'JPY',
        discountType: 'percentage',
        discountValue: '10',
        id: 'yen-zero',
        isPublic: true,
        minSubtotal: '0',
      },
    ]);

    expect(await availableIds(null)).toEqual(['anyone', 'yen-pct', 'yen-zero']);
  });

  it('取消或退回的訂單不算用過', async () => {
    await addOrder('o1', 'ONCE', { orderStatus: 'OrderCancelled' });
    await addOrder('o2', 'ONCE', { orderStatus: 'OrderReturned' });

    expect(await availableIds('a')).toContain('once');
  });

  it('限定門市的券只計算在適用門市的訂單', async () => {
    await addOrder('o1', 'SCOPED', { sellerId: 'outside' });
    expect(await availableIds('a')).toContain('scoped');

    await addOrder('o2', 'SCOPED', { sellerId: 'other' });
    expect(await availableIds('a')).not.toContain('scoped');
  });

  it('未登入時仍不列出有每人限用次數的券', async () => {
    expect(await availableIds(null)).toEqual(['anyone']);
  });

  describe('指定品項的公開券', () => {
    beforeEach(async () => {
      await client.exec(
        `truncate catalog_section cascade;
         insert into menu (id, organization_id, name) values ('menu', 'org', '{}'), ('menu-other', 'other', '{}');
         insert into catalog_section (id, parent_catalog_section_id, name) values
           ('drinks', null, '{}'), ('coffee', 'drinks', '{}'), ('dessert', null, '{}');
         insert into catalog_item (id, catalog_section_id, name) values
           ('latte', 'coffee', '{}'), ('cake', 'dessert', '{}');
         insert into menu_item (id, menu_id, catalog_item_id) values
           ('org-latte', 'menu', 'latte'), ('other-cake', 'menu-other', 'cake');
         insert into offer (id, menu_item_id, price, availability) values
           ('offer-latte', 'org-latte', 100, 'InStock');`,
      );
      const itemCoupon = (
        id: string,
        targets: Partial<typeof coupon.$inferInsert>,
      ) => ({
        code: id,
        discountType: 'fixed' as const,
        discountValue: '50',
        id,
        isPublic: true,
        scope: 'item' as const,
        ...targets,
      });
      await db.insert(coupon).values([
        itemCoupon('latte-only', { menuItemIds: ['latte'] }),
        itemCoupon('any-drink', { menuSectionIds: ['drinks'] }),
        itemCoupon('cake-only', { menuItemIds: ['cake'] }),
        itemCoupon('latte-with-dessert', {
          menuItemIds: ['latte'],
          requiredMenuSectionIds: ['dessert'],
        }),
      ]);
    });

    it('只列出本店有賣的品項用得到的券', async () => {
      expect(await availableIds(null)).toEqual([
        'any-drink',
        'anyone',
        'latte-only',
      ]);
    });

    it('需同時點購的分類本店也有賣時才列出', async () => {
      await db.insert(coupon).values({
        code: 'latte-with-drink',
        discountType: 'fixed',
        discountValue: '50',
        id: 'latte-with-drink',
        isPublic: true,
        menuItemIds: ['latte'],
        requiredMenuSectionIds: ['drinks'],
        scope: 'item',
      });
      expect(await availableIds(null)).not.toContain('latte-with-drink');

      await client.exec(
        `insert into catalog_item (id, catalog_section_id, name) values ('tea', 'drinks', '{}');
         insert into menu_item (id, menu_id, catalog_item_id) values
           ('org-tea', 'menu', 'tea'), ('org-cake', 'menu', 'cake');`,
      );
      expect(await availableIds(null)).toEqual(
        expect.arrayContaining(['latte-with-dessert', 'latte-with-drink']),
      );
    });

    it('最多折一份時，多點一份就算點了需同時點購的分類', async () => {
      await client.exec(
        `update coupon set required_menu_section_ids = '{drinks}', max_discounted_quantity = 1 where id = 'latte-only'`,
      );

      expect(await availableIds(null)).toContain('latte-only');
    });

    it.each([
      ['品項在本店下架', `update offer set availability = 'Discontinued'`],
      ['品牌停售品項', `update catalog_item set discontinued = true`],
      [
        '上層分類在本店隱藏',
        `insert into menu_section (id, menu_id, catalog_section_id, hidden) values ('s', 'menu', 'drinks', true)`,
      ],
    ])('%s時不列出', async (_, statement) => {
      await client.exec(statement);

      expect(await availableIds(null)).toEqual(['anyone']);
    });

    it('暫時售完時照常列出', async () => {
      await client.exec(`update offer set availability = 'SoldOut'`);

      expect(await availableIds(null)).toContain('latte-only');
    });

    it('錢包裡的券照常列出', async () => {
      await db.insert(userCoupon).values({
        couponId: 'cake-only',
        id: 'voucher',
        source: 'claimed',
        userId: 'a',
      });

      expect(await availableIds('a')).toContain('cake-only');
    });
  });

  describe('錢包券的個人到期日', () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60 * 60_000);
    const items = [
      {
        catalogItemId: 'cake',
        menuSectionIds: ['dessert'],
        orderQuantity: 1,
        unitPrice: '100.00',
      },
    ] as ResolvedOrderItem[];

    const addVoucher = (
      id: string,
      couponId: string,
      expiresAt: Date | null,
      createdAt = new Date(),
    ) =>
      db.insert(userCoupon).values({
        couponId,
        createdAt,
        expiresAt,
        id,
        source: 'birthday',
        userId: 'a',
      });

    beforeEach(async () => {
      await db.insert(coupon).values({
        code: 'BDAY',
        discountType: 'fixed',
        discountValue: '50',
        id: 'bday',
      });
    });

    it('已過期的錢包券不列出，同一張公開券也不會改以公開券列出', async () => {
      await addVoucher('expired-bday', 'bday', past);
      await addVoucher('expired-anyone', 'anyone', past);

      expect(await availableIds('a')).toEqual(['once', 'scoped', 'twice']);
      expect(await availableIds('b')).toContain('anyone');
    });

    it('未過期與沒有到期日的錢包券照常列出並帶到期日', async () => {
      await addVoucher('future-bday', 'bday', future);
      await addVoucher('wallet-anyone', 'anyone', null, past);

      const available = await service.getAvailable('biru', 'a');
      expect(available.filter((c) => c.userCouponId)).toEqual([
        expect.objectContaining({
          expiresAt: future,
          id: 'bday',
          userCouponId: 'future-bday',
        }),
        expect.objectContaining({
          expiresAt: null,
          id: 'anyone',
          userCouponId: 'wallet-anyone',
        }),
      ]);
    });

    it('別人已過期未使用的錢包券不佔公開券的總量', async () => {
      await db
        .update(coupon)
        .set({ totalLimit: 1 })
        .where(eq(coupon.id, 'anyone'));
      await db.insert(userCoupon).values({
        couponId: 'anyone',
        expiresAt: past,
        id: 'expired-b',
        source: 'birthday',
        userId: 'b',
      });

      expect(await availableIds('a')).toContain('anyone');
    });

    it('只剩已過期的錢包券時，以代碼使用也回已過期', async () => {
      await addVoucher('expired-bday', 'bday', past);

      await expect(
        service.getApplicableCoupon('org', 'BDAY', items, 'a'),
      ).rejects.toMatchObject({ response: { code: 'expired' } });
    });

    it('同一張券有未過期的錢包券時使用它，而不是較新的已過期券', async () => {
      await addVoucher(
        'future-bday',
        'bday',
        future,
        new Date(Date.now() - 1000),
      );
      await addVoucher('expired-bday', 'bday', past);

      await expect(
        service.getApplicableCoupon('org', 'BDAY', items, 'a'),
      ).resolves.toMatchObject({ discount: 50, userCouponId: 'future-bday' });
    });

    it('同一張券有多張可用的錢包券時先用最早到期的，沒有期限的最後用', async () => {
      await addVoucher('no-expiry', 'bday', null);
      await addVoucher(
        'later',
        'bday',
        new Date(future.getTime() + 86_400_000),
        new Date(Date.now() - 2000),
      );
      await addVoucher('soonest', 'bday', future, new Date(Date.now() - 1000));

      await expect(
        service.getApplicableCoupon('org', 'BDAY', items, 'a'),
      ).resolves.toMatchObject({ userCouponId: 'soonest' });
    });

    it('自動發放且未公開的券，沒有錢包券時不能只輸入代碼使用', async () => {
      await db
        .update(coupon)
        .set({ issueTrigger: 'birthday' })
        .where(eq(coupon.id, 'bday'));

      for (const userId of ['a', null])
        await expect(
          service.getApplicableCoupon('org', 'BDAY', items, userId),
        ).rejects.toMatchObject({ response: { code: 'walletOnly' } });

      await addVoucher('future-bday', 'bday', future);
      await expect(
        service.getApplicableCoupon('org', 'BDAY', items, 'a'),
      ).resolves.toMatchObject({ discount: 50, userCouponId: 'future-bday' });
    });

    it('可領取且未公開的券，沒領取時不能只輸入代碼使用', async () => {
      await db
        .update(coupon)
        .set({ isClaimable: true })
        .where(eq(coupon.id, 'bday'));

      await expect(
        service.getApplicableCoupon('org', 'BDAY', items, 'a'),
      ).rejects.toMatchObject({ response: { code: 'walletOnly' } });
    });

    it('自動發放或可領取但公開的券，照常可以輸入代碼使用', async () => {
      await db
        .update(coupon)
        .set({ isClaimable: true, issueTrigger: 'signup', isPublic: true })
        .where(eq(coupon.id, 'bday'));

      await expect(
        service.getApplicableCoupon('org', 'BDAY', items, null),
      ).resolves.toMatchObject({ discount: 50, userCouponId: null });
    });

    it('核銷時錢包券已過期就拒絕', async () => {
      await addVoucher('expired-bday', 'bday', past);
      const [found] = await db
        .select()
        .from(coupon)
        .where(eq(coupon.id, 'bday'));

      await expect(
        service.redeem(db as unknown as DrizzleDB, {
          coupon: found,
          orderId: 'order',
          userCouponId: 'expired-bday',
          userId: 'a',
        }),
      ).rejects.toMatchObject({ response: { code: 'usedUp' } });
    });
  });
});
