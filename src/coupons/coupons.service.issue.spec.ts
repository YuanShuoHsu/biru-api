import { readFileSync } from 'node:fs';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

describe('CouponsService 註冊禮、生日券與滿額券發放', () => {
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
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate user_coupon, coupon, order_item, "order", organization, "user" cascade',
    );
    await client.query(
      `insert into "user" (id, name, email, first_name, birth_date) values
        ('may', '五月', 'may@example.com', '五月', '1990-05-20'),
        ('june', '六月', 'june@example.com', '六月', '1990-06-01'),
        ('none', '未填', 'none@example.com', '未填', null)`,
    );
    await db.insert(coupon).values([
      {
        code: 'WELCOME',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        discountType: 'fixed',
        discountValue: '50',
        id: 'signup',
        issueTrigger: 'signup',
      },
      {
        code: 'BIRTHDAY',
        discountType: 'fixed',
        discountValue: '100',
        id: 'birthday',
        issueTrigger: 'birthday',
      },
      {
        code: 'OFF',
        discountType: 'fixed',
        discountValue: '100',
        id: 'inactive-signup',
        isActive: false,
        issueTrigger: 'signup',
      },
    ]);
  });

  const wallet = () =>
    db
      .select({
        couponId: userCoupon.couponId,
        source: userCoupon.source,
        userId: userCoupon.userId,
      })
      .from(userCoupon)
      .orderBy(userCoupon.userId, userCoupon.couponId);

  const signUp = (id: string, createdAt: string) =>
    client.query(
      `insert into "user" (id, name, email, first_name, created_at) values ($1, $1, $1 || '@example.com', $1, $2)`,
      [id, createdAt],
    );

  const paidOrder = async (id: string, paymentDate: string) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, payment_date)
         values ($1, '{"name":"客人"}', 'pickup', $1, 'OrderDelivered', 'Credit', 'org', 300, 'may', $2)`,
      [id, paymentDate],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
         values ($1, $1, 'latte', 'latte', 1, 300)`,
      [id],
    );
  };

  it('註冊禮只發給券開始後才註冊的會員', async () => {
    await db
      .update(coupon)
      .set({ createdAt: new Date('2026-03-01T00:00:00Z') })
      .where(eq(coupon.id, 'signup'));
    await signUp('early', '2026-02-28T23:59:59Z');
    await signUp('late', '2026-03-01T00:00:00Z');

    await service.issueSignupCoupons('early');
    await service.issueSignupCoupons('late');

    await expect(wallet()).resolves.toEqual([
      { couponId: 'signup', source: 'signup', userId: 'late' },
    ]);
  });

  it('註冊禮有 validFrom 時以 validFrom 為開始', async () => {
    await db
      .update(coupon)
      .set({
        createdAt: new Date('2026-01-01T00:00:00Z'),
        validFrom: new Date('2026-03-01T00:00:00Z'),
      })
      .where(eq(coupon.id, 'signup'));
    await signUp('before', '2026-02-01T00:00:00Z');
    await signUp('after', '2026-03-02T00:00:00Z');

    await service.issueSignupCoupons('before');
    await service.issueSignupCoupons('after');

    await expect(wallet()).resolves.toEqual([
      { couponId: 'signup', source: 'signup', userId: 'after' },
    ]);
  });

  it('滿額券只算券開始後付款的訂單', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
         values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(coupon).values({
      code: 'SPEND',
      createdAt: new Date('2026-03-01T00:00:00Z'),
      discountType: 'fixed',
      discountValue: '30',
      id: 'spend',
      issueMinSpend: '200',
      issueTrigger: 'spend',
    });
    await paidOrder('old-1', '2026-02-10T00:00:00Z');
    await paidOrder('old-2', '2026-02-20T00:00:00Z');
    await paidOrder('new', '2026-03-05T00:00:00Z');

    await service['issueEligibleCoupons']('org', 'may');
    await service['issueEligibleCoupons']('org', 'may');

    await expect(
      wallet().then((rows) => rows.filter((row) => row.source === 'spend')),
    ).resolves.toEqual([{ couponId: 'spend', source: 'spend', userId: 'may' }]);
  });

  it('滿額券改了開始時間後，開始前發的券不抵掉之後的達標訂單', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
         values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(coupon).values({
      code: 'SPEND',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      discountType: 'fixed',
      discountValue: '30',
      id: 'spend',
      issueMinSpend: '200',
      issueTrigger: 'spend',
      validFrom: new Date('2026-03-01T00:00:00Z'),
    });
    await paidOrder('old', '2026-02-10T00:00:00Z');
    await paidOrder('new', '2026-03-05T00:00:00Z');
    await db.insert(userCoupon).values({
      couponId: 'spend',
      createdAt: new Date('2026-02-10T00:00:00Z'),
      id: 'issued-before',
      source: 'spend',
      sourceOrderId: 'old',
      userId: 'may',
    });

    await service['issueEligibleCoupons']('org', 'may');
    await service['issueEligibleCoupons']('org', 'may');

    await expect(
      wallet().then((rows) => rows.filter((row) => row.source === 'spend')),
    ).resolves.toHaveLength(2);
  });

  it('打開跨店錢包時發放已達門檻的門市滿額券，重複打開不會多發', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
         values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(coupon).values({
      applicableOrganizationIds: ['org'],
      code: 'SPEND',
      createdAt: new Date('2026-03-01T00:00:00Z'),
      discountType: 'fixed',
      discountValue: '30',
      id: 'spend',
      issueMinSpend: '200',
      issueTrigger: 'spend',
    });
    await paidOrder('paid', '2026-03-05T00:00:00Z');

    await service.getAllMine('may');
    const mine = await service.getAllMine('may');

    expect(
      mine
        .filter(({ source }) => source === 'spend')
        .map(({ coupon: c }) => c.id),
    ).toEqual(['spend']);
    await expect(
      wallet().then((rows) => rows.filter((row) => row.source === 'spend')),
    ).resolves.toEqual([{ couponId: 'spend', source: 'spend', userId: 'may' }]);
  });

  it('註冊禮的總量已被領完或用完時不再發放', async () => {
    await db
      .update(coupon)
      .set({ totalLimit: 2, usedCount: 1 })
      .where(eq(coupon.id, 'signup'));
    await signUp('first', '2026-03-01T00:00:00Z');
    await signUp('second', '2026-03-02T00:00:00Z');

    await service.issueSignupCoupons('first');
    await service.issueSignupCoupons('second');

    await expect(wallet()).resolves.toEqual([
      { couponId: 'signup', source: 'signup', userId: 'first' },
    ]);
  });

  it('滿額券的缺額只補到總量剩下的名額', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
         values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(coupon).values({
      code: 'SPEND',
      createdAt: new Date('2026-03-01T00:00:00Z'),
      discountType: 'fixed',
      discountValue: '30',
      id: 'spend',
      issueMinSpend: '200',
      issueTrigger: 'spend',
      totalLimit: 3,
      usedCount: 1,
    });
    await paidOrder('a', '2026-03-05T00:00:00Z');
    await paidOrder('b', '2026-03-06T00:00:00Z');
    await paidOrder('c', '2026-03-07T00:00:00Z');

    await service['issueEligibleCoupons']('org', 'may');

    await expect(
      wallet().then((rows) => rows.filter((row) => row.source === 'spend')),
    ).resolves.toHaveLength(2);
  });

  it('滿額券只累計與券同幣別門市的訂單', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, currency) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'TWD'),
         ('tokyo', 'Tokyo', 'tokyo', now(), 'JP', '東京都', '渋谷区', '道玄坂', 'JPY')`,
    );
    await db.insert(coupon).values({
      code: 'SPEND',
      createdAt: new Date('2026-03-01T00:00:00Z'),
      discountType: 'fixed',
      discountValue: '30',
      id: 'spend',
      issueMinSpend: '200',
      issueTrigger: 'spend',
    });
    await paidOrder('twd', '2026-03-05T00:00:00Z');
    await paidOrder('jpy', '2026-03-06T00:00:00Z');
    await client.query(
      `update "order" set seller_id = 'tokyo' where id = 'jpy'`,
    );

    await service['issueEligibleCoupons']('org', 'may');

    await expect(
      wallet().then((rows) => rows.filter((row) => row.source === 'spend')),
    ).resolves.toHaveLength(1);
  });

  it('註冊禮只發啟用中的註冊券，重複呼叫不會多發', async () => {
    await service.issueSignupCoupons('none');
    await service.issueSignupCoupons('none');

    await expect(wallet()).resolves.toEqual([
      { couponId: 'signup', source: 'signup', userId: 'none' },
    ]);
  });

  it('生日券依平台時區的月份發給當月壽星，同一年不重發', async () => {
    const mayFirstTaipei = new Date('2026-04-30T16:00:00Z');

    await expect(service.issueBirthdayCoupons(mayFirstTaipei)).resolves.toBe(1);
    await service.issueBirthdayCoupons(new Date('2026-05-20T04:00:00Z'));

    await expect(wallet()).resolves.toEqual([
      { couponId: 'birthday', source: 'birthday', userId: 'may' },
    ]);
  });

  const expiries = () =>
    db
      .select({ source: userCoupon.source, expiresAt: userCoupon.expiresAt })
      .from(userCoupon)
      .orderBy(userCoupon.source);

  it('生日券在生日月份結束（台灣時間）時到期', async () => {
    await service.issueBirthdayCoupons(new Date('2026-04-30T16:00:00Z'));

    await expect(expiries()).resolves.toEqual([
      { source: 'birthday', expiresAt: new Date('2026-05-31T16:00:00Z') },
    ]);
  });

  it('12 月壽星的生日券在隔年 1 月 1 日（台灣時間）到期', async () => {
    await client.query(
      `insert into "user" (id, name, email, first_name, birth_date) values
        ('dec', '十二月', 'dec@example.com', '十二月', '1990-12-31')`,
    );

    await service.issueBirthdayCoupons(new Date('2026-12-31T15:59:59Z'));

    await expect(expiries()).resolves.toEqual([
      { source: 'birthday', expiresAt: new Date('2026-12-31T16:00:00Z') },
    ]);
  });

  it('只適用已停業門市的券不自動發放，復業後打開錢包會補發', async () => {
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, closed_at) values ('closed', '已停業', 'closed', now(), 'TW', '桃園市', '大園區', '中正東路二段', now())`,
    );
    await db
      .update(coupon)
      .set({ applicableOrganizationIds: ['closed'] })
      .where(eq(coupon.id, 'signup'));
    await signUp('new', '2026-03-01T00:00:00Z');

    await service.issueSignupCoupons('new');
    expect(await wallet()).toEqual([]);

    await client.exec('update organization set closed_at = null');
    await service.getAllMine('new');
    expect(await wallet()).toEqual([
      { couponId: 'signup', source: 'signup', userId: 'new' },
    ]);
  });

  it('註冊禮沒有個人到期日', async () => {
    await service.issueSignupCoupons('none');

    await expect(expiries()).resolves.toEqual([
      { source: 'signup', expiresAt: null },
    ]);
  });

  it('每日排程只處理今年還沒拿到生日券的壽星', async () => {
    const may20 = new Date('2026-05-20T04:00:00Z');

    await expect(service.issueBirthdayCoupons(may20)).resolves.toBe(1);
    await expect(service.issueBirthdayCoupons(may20)).resolves.toBe(0);
  });

  it('去年拿過生日券的壽星今年仍會拿到', async () => {
    await db.insert(userCoupon).values({
      couponId: 'birthday',
      createdAt: new Date('2025-12-31T15:59:59Z'),
      id: 'last-year',
      source: 'birthday',
      userId: 'may',
    });

    await expect(
      service.issueBirthdayCoupons(new Date('2026-05-20T04:00:00Z')),
    ).resolves.toBe(1);
    await expect(
      wallet().then((rows) => rows.filter((row) => row.userId === 'may')),
    ).resolves.toHaveLength(2);
  });

  it('新增第二張生日券時，已拿過第一張的壽星仍會補到新券', async () => {
    const may20 = new Date('2026-05-20T04:00:00Z');
    await service.issueBirthdayCoupons(may20);
    await db.insert(coupon).values({
      code: 'BIRTHDAY2',
      discountType: 'fixed',
      discountValue: '50',
      id: 'birthday-2',
      issueTrigger: 'birthday',
    });

    await expect(service.issueBirthdayCoupons(may20)).resolves.toBe(1);
    await expect(wallet()).resolves.toEqual([
      { couponId: 'birthday', source: 'birthday', userId: 'may' },
      { couponId: 'birthday-2', source: 'birthday', userId: 'may' },
    ]);
  });

  it('生日券的總量已用完時不發券，也不再處理當月壽星', async () => {
    await db
      .update(coupon)
      .set({ totalLimit: 1, usedCount: 1 })
      .where(eq(coupon.id, 'birthday'));

    await expect(
      service.issueBirthdayCoupons(new Date('2026-05-20T04:00:00Z')),
    ).resolves.toBe(0);

    await expect(wallet()).resolves.toEqual([]);
  });

  it('其中一張生日券總量用完時，其他生日券照發，只缺用完那張的壽星不再處理', async () => {
    const may20 = new Date('2026-05-20T04:00:00Z');
    await db.insert(coupon).values({
      code: 'BIRTHDAY2',
      discountType: 'fixed',
      discountValue: '50',
      id: 'birthday-2',
      issueTrigger: 'birthday',
      totalLimit: 1,
      usedCount: 1,
    });

    await expect(service.issueBirthdayCoupons(may20)).resolves.toBe(1);
    await expect(service.issueBirthdayCoupons(may20)).resolves.toBe(0);
    await expect(wallet()).resolves.toEqual([
      { couponId: 'birthday', source: 'birthday', userId: 'may' },
    ]);
  });

  it('滿額券沒有剩下名額時不補發', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
         values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(coupon).values({
      code: 'SPEND',
      createdAt: new Date('2026-03-01T00:00:00Z'),
      discountType: 'fixed',
      discountValue: '30',
      id: 'spend',
      issueMinSpend: '200',
      issueTrigger: 'spend',
      totalLimit: 1,
      usedCount: 1,
    });
    await paidOrder('a', '2026-03-05T00:00:00Z');

    await service['issueEligibleCoupons']('org', 'may');

    await expect(
      wallet().then((rows) => rows.filter((row) => row.source === 'spend')),
    ).resolves.toEqual([]);
  });

  it('已過期未使用的生日券不再佔總量，下一位壽星仍拿得到', async () => {
    await db
      .update(coupon)
      .set({ totalLimit: 1 })
      .where(eq(coupon.id, 'birthday'));
    await db.insert(userCoupon).values({
      couponId: 'birthday',
      expiresAt: new Date('2026-05-31T16:00:00Z'),
      id: 'expired',
      source: 'birthday',
      userId: 'none',
    });

    await service.issueBirthdayCoupons(new Date('2026-06-01T04:00:00Z'));

    await expect(
      wallet().then((rows) => rows.filter((row) => row.userId === 'june')),
    ).resolves.toEqual([
      { couponId: 'birthday', source: 'birthday', userId: 'june' },
    ]);
  });

  it('沒有啟用中的生日券時不發券', async () => {
    await db.delete(coupon);

    await expect(
      service.issueBirthdayCoupons(new Date('2026-05-01T00:00:00Z')),
    ).resolves.toBe(0);
    await expect(wallet()).resolves.toEqual([]);
  });

  describe('滿額券的來源訂單', () => {
    beforeEach(async () => {
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
           values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      );
      await db.insert(coupon).values({
        code: 'SPEND',
        createdAt: new Date('2026-03-01T00:00:00Z'),
        discountType: 'fixed',
        discountValue: '30',
        id: 'spend',
        issueMinSpend: '200',
        issueTrigger: 'spend',
      });
      await paidOrder('a', '2026-03-05T00:00:00Z');
    });

    const openWallet = () => service['issueEligibleCoupons']('org', 'may');

    const revoke = (orderId = 'a') =>
      service.revokeUnearnedSpendCoupons(db as unknown as DrizzleDB, orderId);

    const sourceOrders = async () =>
      (
        await db
          .select({ sourceOrderId: userCoupon.sourceOrderId })
          .from(userCoupon)
          .where(eq(userCoupon.couponId, 'spend'))
          .orderBy(userCoupon.sourceOrderId)
      ).map(({ sourceOrderId }) => sourceOrderId);

    const refundOrder = (amount: number, status = 'settled') =>
      client.query(
        `insert into refund (id, order_id, amount, scope, channel, status) values (gen_random_uuid(), 'a', $1, 'partial', 'manual', $2)`,
        [amount, status],
      );

    const setStatus = (status: string) =>
      client.query(`update "order" set order_status = $1 where id = 'a'`, [
        status,
      ]);

    it('每筆達標訂單發一張並記下訂單', async () => {
      await paidOrder('b', '2026-03-06T00:00:00Z');

      await openWallet();
      await openWallet();

      await expect(sourceOrders()).resolves.toEqual(['a', 'b']);
    });

    it('依序鎖會員、訂單、券，與退款先鎖訂單再更新券的順序一致', async () => {
      await db
        .update(coupon)
        .set({ totalLimit: 5 })
        .where(eq(coupon.id, 'spend'));
      const locks: string[] = [];
      const logged = drizzle(client, {
        logger: {
          logQuery: (query) => {
            const [, table, strength] =
              / from "(\w+)".* for (no key update|share|update)$/.exec(query) ??
              [];
            if (strength) locks.push(`${table}:${strength}`);
          },
        },
        schema,
      });

      await new CouponsService(
        logged as unknown as DrizzleDB,
        {} as OrderPricingService,
      )['issueEligibleCoupons']('org', 'may');

      expect(locks).toEqual([
        'user:no key update',
        'order:share',
        'coupon:update',
      ]);
      await expect(sourceOrders()).resolves.toEqual(['a']);
    });

    it('全額退款後收回未使用的券，不影響其他訂單的券，也不會再補發', async () => {
      await paidOrder('b', '2026-03-06T00:00:00Z');
      await openWallet();
      await setStatus('OrderReturned');

      await revoke();
      await openWallet();

      await expect(sourceOrders()).resolves.toEqual(['b']);
    });

    it('退款後不追回已使用的券，之後達標的訂單照常發券', async () => {
      await openWallet();
      await db
        .update(userCoupon)
        .set({ usedAt: new Date() })
        .where(eq(userCoupon.sourceOrderId, 'a'));
      await setStatus('OrderReturned');

      await revoke();
      await paidOrder('b', '2026-03-06T00:00:00Z');
      await openWallet();

      await expect(sourceOrders()).resolves.toEqual(['a', 'b']);
    });

    it('部分退款後實付仍達門檻就保留，低於門檻才收回且不再補發', async () => {
      await openWallet();

      await refundOrder(100);
      await revoke();
      await expect(sourceOrders()).resolves.toEqual(['a']);

      await refundOrder(1);
      await revoke();
      await openWallet();
      await expect(sourceOrders()).resolves.toEqual([]);
    });

    it('退刷結果未明的退款還不收回', async () => {
      await openWallet();
      await refundOrder(200, 'pending');

      await revoke();

      await expect(sourceOrders()).resolves.toEqual(['a']);
    });

    it('發券後才調高門檻，不會因小額退款收回', async () => {
      await openWallet();
      await db
        .update(coupon)
        .set({ issueMinSpend: '500' })
        .where(eq(coupon.id, 'spend'));
      await refundOrder(1);

      await revoke();

      await expect(sourceOrders()).resolves.toEqual(['a']);
    });

    it('打開錢包前就退到低於門檻的訂單不發券', async () => {
      await refundOrder(150);

      await openWallet();

      await expect(sourceOrders()).resolves.toEqual([]);
    });

    it('現金單退回待付款時收回，重新收款後再發一張', async () => {
      await openWallet();
      await client.query(
        `update "order" set order_status = 'OrderPaymentDue', payment_date = null where id = 'a'`,
      );
      await revoke();
      await expect(sourceOrders()).resolves.toEqual([]);

      await client.query(
        `update "order" set order_status = 'OrderProcessing', payment_date = '2026-03-07' where id = 'a'`,
      );
      await openWallet();
      await expect(sourceOrders()).resolves.toEqual(['a']);
    });

    it('還券時來源訂單已退款就一併收回', async () => {
      await openWallet();
      await paidOrder('b', '2026-02-06T00:00:00Z');
      await db
        .update(userCoupon)
        .set({ orderId: 'b', usedAt: new Date() })
        .where(eq(userCoupon.sourceOrderId, 'a'));
      await setStatus('OrderReturned');
      await revoke();
      await expect(sourceOrders()).resolves.toEqual(['a']);

      await service.restore(db as unknown as DrizzleDB, {
        code: 'SPEND',
        orderId: 'b',
      });

      await expect(sourceOrders()).resolves.toEqual([]);
    });

    it('依付款與發券先後把既有的滿額券對回訂單，開始前發的不對', async () => {
      await paidOrder('b', '2026-03-06T00:00:00Z');
      await paidOrder('before-start', '2026-02-01T00:00:00Z');
      await db.insert(userCoupon).values(
        [
          ['earlier', '2026-02-10'],
          ['first', '2026-03-10'],
          ['second', '2026-03-11'],
          ['extra', '2026-03-12'],
        ].map(([id, createdAt]) => ({
          couponId: 'spend',
          createdAt: new Date(createdAt),
          id,
          source: 'spend' as const,
          userId: 'may',
        })),
      );
      const backfill = readFileSync(
        './drizzle/0373_user_coupon_source_order.sql',
        'utf8',
      )
        .split('--> statement-breakpoint')
        .at(-1)!;

      await client.exec(backfill);
      await openWallet();

      await expect(
        db
          .select({
            id: userCoupon.id,
            sourceOrderId: userCoupon.sourceOrderId,
          })
          .from(userCoupon)
          .where(eq(userCoupon.couponId, 'spend'))
          .orderBy(userCoupon.createdAt),
      ).resolves.toEqual([
        { id: 'earlier', sourceOrderId: null },
        { id: 'first', sourceOrderId: 'a' },
        { id: 'second', sourceOrderId: 'b' },
        { id: 'extra', sourceOrderId: null },
      ]);
    });
  });
});
