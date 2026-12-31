import { randomUUID } from 'crypto';

import type { PGlite } from '@electric-sql/pglite';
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

describe('CouponsService 新客優惠要先用 LINE 驗證', () => {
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

  const linkLine = (userId: string, accountId = 'U-line') =>
    client.query(
      `insert into account (id, account_id, provider_id, user_id, updated_at)
       values ($1, $2, 'line', $3, now())`,
      [randomUUID(), accountId, userId],
    );

  const unlinkLine = (userId: string) =>
    client.query(
      `delete from account where provider_id = 'line' and user_id = $1`,
      [userId],
    );

  const deliverOrder = (userId: string) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id)
       values ($1, '{}', 'pickup', '1', 'OrderDelivered', 'Cash', 'org', 200, $2)`,
      [randomUUID(), userId],
    );

  const identities = async () =>
    (
      await client.query<{ identity_hash: string; user_id: string | null }>(
        'select identity_hash, user_id from new_customer_identity',
      )
    ).rows;

  const walletOf = async (userId: string) =>
    (
      await db.query.userCoupon.findMany({
        where: (table, { eq }) => eq(table.userId, userId),
      })
    ).map(({ couponId }) => couponId);

  const refusedWith = (code: string) => ({ response: { code }, status: 400 });

  const apply = (code: string, userId = 'member') =>
    service.getApplicableCoupon('org', code, items, userId);

  const redeem = async (
    couponId: string,
    userId: string,
    userCouponId: string | null = null,
  ) => {
    const found = await db.query.coupon.findFirst({
      where: (table, { eq }) => eq(table.id, couponId),
    });
    return db.transaction((tx) =>
      service.redeem(tx as unknown as DrizzleDB, {
        coupon: found!,
        orderId: 'order',
        userCouponId,
        userId,
      }),
    );
  };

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

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    vi.stubEnv('LINE_CLIENT_ID', 'client-id');
    vi.stubEnv('LINE_CLIENT_SECRET', 'client-secret');
    await client.exec(
      `truncate new_customer_identity, account, "order", user_coupon, coupon, organization, "user" cascade;
       insert into "user" (id, name, email, first_name) values
         ('member', 'Member', 'member@example.com', 'Member'),
         ('again', 'Member', 'again@example.com', 'Member');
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
        code: 'HELLO',
        discountType: 'fixed',
        discountValue: '30',
        id: 'hello',
        issueTrigger: 'signup',
        validFrom: new Date('2020-01-01'),
      },
      {
        code: 'ANYONE',
        discountType: 'fixed',
        discountValue: '80',
        id: 'anyone',
        isClaimable: true,
        isPublic: true,
      },
    ]);
  });

  it('還沒驗證時不能領、不能用、不能發放，其他優惠券照常', async () => {
    await expect(service.claim('welcome', 'member')).rejects.toMatchObject(
      refusedWith('verificationRequired'),
    );
    await expect(apply('WELCOME')).rejects.toMatchObject(
      refusedWith('verificationRequired'),
    );
    await expect(redeem('welcome', 'member')).rejects.toMatchObject(
      refusedWith('verificationRequired'),
    );
    await expect(
      service.grant('welcome', 'member@example.com', 'admin'),
    ).rejects.toMatchObject(refusedWith('grantVerificationRequired'));
    await expect(apply('ANYONE')).resolves.toMatchObject({ discount: 80 });
    await expect(service.claim('anyone', 'member')).resolves.toBeDefined();

    expect(await walletOf('member')).toEqual(['anyone']);
    expect(await identities()).toEqual([]);
  });

  it('還沒驗證時照常列出並標示要先驗證，註冊禮也列出來', async () => {
    const claimable = await service.getAllClaimable('member');

    expect(
      Object.fromEntries(claimable.map((c) => [c.id, c.verificationRequired])),
    ).toEqual({ anyone: false, hello: true, welcome: true });
    await expect(service.getClaimable('biru', 'member')).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'welcome', verificationRequired: true }),
      ]),
    );
    await expect(service.getAvailable('biru', 'member')).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'welcome', verificationRequired: true }),
        expect.objectContaining({ id: 'anyone', verificationRequired: false }),
      ]),
    );
    await expect(
      service.suggestNewCustomerOffer(
        'biru',
        { items: [], mode: 'pickup' },
        'member',
      ),
    ).resolves.toEqual({ code: null });
  });

  it('已完成首次消費的會員不會被要求驗證', async () => {
    await deliverOrder('member');

    await expect(service.claim('welcome', 'member')).rejects.toMatchObject(
      refusedWith('firstPurchaseCompleted'),
    );
    expect(
      (await service.getAllClaimable('member')).map(({ id }) => id).sort(),
    ).toEqual(['anyone', 'hello']);
  });

  it('註冊禮等驗證後才發，只記雜湊', async () => {
    await service.issueSignupCoupons('member');
    expect(await walletOf('member')).toEqual([]);

    await linkLine('member');
    await service.issueSignupCoupons('member');
    await service.issueSignupCoupons('member');

    expect(await walletOf('member')).toEqual(['hello']);
    const [identity, ...rest] = await identities();
    expect(rest).toEqual([]);
    expect(identity.user_id).toBe('member');
    expect(identity.identity_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (await service.getAllClaimable('member')).map(({ id }) => id).sort(),
    ).toEqual(['anyone', 'welcome']);
  });

  it('驗證後可以領取和使用，同一位會員的其他新客優惠不受影響', async () => {
    await linkLine('member');

    await expect(service.claim('welcome', 'member')).resolves.toMatchObject({
      coupon: { code: 'WELCOME' },
    });
    await service.issueSignupCoupons('member');
    await expect(apply('WELCOME')).resolves.toMatchObject({ discount: 50 });

    expect((await walletOf('member')).sort()).toEqual(['hello', 'welcome']);
    expect(await identities()).toHaveLength(1);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['解除連結後連到另一個帳號', () => unlinkLine('member')],
    [
      '刪除帳號後重新註冊',
      () => client.query(`delete from "user" where id = 'member'`),
    ],
  ])('%s，不能再拿新客優惠', async (_, leave) => {
    await linkLine('member');
    await service.claim('welcome', 'member');
    await leave();
    await linkLine('again');

    await service.issueSignupCoupons('again');
    await expect(service.claim('welcome', 'again')).rejects.toMatchObject(
      refusedWith('identityUsed'),
    );
    await expect(apply('WELCOME', 'again')).rejects.toMatchObject(
      refusedWith('identityUsed'),
    );
    await expect(redeem('welcome', 'again')).rejects.toMatchObject(
      refusedWith('identityUsed'),
    );
    await expect(
      service.grant('welcome', 'again@example.com', 'admin'),
    ).rejects.toMatchObject(refusedWith('grantNotNewCustomer'));
    expect(await walletOf('again')).toEqual([]);
    expect(
      (await service.getAllClaimable('again')).map(({ id }) => id),
    ).toEqual(['anyone']);
    expect(
      (await service.getAvailable('biru', 'again')).map(({ id }) => id),
    ).toEqual(['anyone']);
  });

  it('只連結、沒拿過新客優惠的 LINE，換到別的帳號仍可以拿', async () => {
    await linkLine('member');
    await unlinkLine('member');
    await linkLine('again');

    await expect(service.claim('welcome', 'again')).resolves.toBeDefined();
  });

  it('直接用代碼送單時也記下 LINE', async () => {
    await linkLine('member');

    await redeem('welcome', 'member');

    expect(await identities()).toMatchObject([{ user_id: 'member' }]);
  });

  it('沒領成時不記下 LINE', async () => {
    await linkLine('member');
    await db.update(coupon).set({ totalLimit: 1, usedCount: 1 });

    await expect(service.claim('welcome', 'member')).rejects.toMatchObject(
      refusedWith('usedUp'),
    );
    await service.issueSignupCoupons('member');

    expect(await identities()).toEqual([]);
  });

  it('已經在錢包裡的新客優惠照常使用，不用驗證', async () => {
    await client.exec(`
      insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id)
      values ('order', '{}', 'pickup', '1', 'OrderPaymentDue', 'Cash', 'org', 200, 'member');
    `);
    await db.insert(userCoupon).values({
      couponId: 'welcome',
      id: 'wallet',
      source: 'claimed',
      userId: 'member',
    });

    await expect(apply('WELCOME')).resolves.toMatchObject({ discount: 50 });
    await expect(
      redeem('welcome', 'member', 'wallet'),
    ).resolves.toBeUndefined();
    await expect(service.getAllMine('member')).resolves.toMatchObject([
      { newCustomerRefusal: null },
    ]);
  });

  describe('生日券', () => {
    beforeEach(async () => {
      await db.insert(coupon).values({
        code: 'BIRTHDAY',
        discountType: 'fixed',
        discountValue: '60',
        id: 'birthday',
        issueTrigger: 'birthday',
      });
      await client.exec(
        `update "user" set birth_date = date_trunc('month', now() at time zone 'Asia/Taipei') - interval '20 years'`,
      );
    });

    const claimableIds = async (userId: string) =>
      (await service.getAllClaimable(userId)).map(({ id }) => id);

    it('還沒消費過的會員驗證後才發，驗證前列出來', async () => {
      await service.issueBirthdayCoupons();
      expect(await walletOf('member')).toEqual([]);
      expect(await service.getAllClaimable('member')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'birthday',
            verificationRequired: true,
          }),
        ]),
      );

      await linkLine('member');
      await service.issueBirthdayCoupons();
      await service.issueBirthdayCoupons();

      expect(await walletOf('member')).toEqual(['birthday']);
      expect(await identities()).toMatchObject([{ user_id: 'member' }]);
      expect(await claimableIds('member')).not.toContain('birthday');
    });

    it('再拿到優惠時，LINE 紀錄的保存期限重新起算', async () => {
      await linkLine('member');
      await service.issueSignupCoupons('member');
      await client.exec(
        `update new_customer_identity set created_at = now() - interval '11 months'`,
      );

      await service.issueBirthdayCoupons();

      const { rows } = await client.query(
        `select 1 from new_customer_identity where created_at > now() - interval '1 day'`,
      );
      expect(rows).toHaveLength(1);
    });

    it('消費過的會員直接發，不用驗證也不記下 LINE', async () => {
      await deliverOrder('member');

      expect(await claimableIds('member')).not.toContain('birthday');
      await service.issueBirthdayCoupons();

      expect(await walletOf('member')).toEqual(['birthday']);
      expect(await identities()).toEqual([]);
    });

    it('同一個 LINE 換新帳號不能再領，消費過後才發', async () => {
      await linkLine('member');
      await service.issueBirthdayCoupons();
      await client.query(`delete from "user" where id = 'member'`);
      await linkLine('again');

      await service.issueBirthdayCoupons();
      expect(await walletOf('again')).toEqual([]);
      expect(await claimableIds('again')).not.toContain('birthday');

      await deliverOrder('again');
      await service.issueBirthdayCoupons();
      expect(await walletOf('again')).toEqual(['birthday']);
    });

    it('不是生日當月的會員不列出來', async () => {
      await client.exec(
        `update "user" set birth_date = birth_date + interval '40 days'`,
      );

      expect(await claimableIds('member')).not.toContain('birthday');
    });
  });

  it('沒設定 LINE 時維持原本的發法', async () => {
    vi.stubEnv('LINE_CLIENT_ID', '');
    vi.stubEnv('LINE_CLIENT_SECRET', '');

    await db.insert(coupon).values({
      code: 'BIRTHDAY',
      discountType: 'fixed',
      discountValue: '60',
      id: 'birthday',
      issueTrigger: 'birthday',
    });
    await client.exec(
      `update "user" set birth_date = date_trunc('month', now() at time zone 'Asia/Taipei') - interval '20 years'`,
    );

    await service.issueSignupCoupons('member');
    await service.issueBirthdayCoupons();
    await service.claim('welcome', 'member');

    expect((await walletOf('member')).sort()).toEqual([
      'birthday',
      'hello',
      'welcome',
    ]);
    expect(await identities()).toEqual([]);
  });
});
