import { randomUUID } from 'crypto';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { CustomerRewardsService } from '../customer-rewards/customer-rewards.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { MailsService } from '../mails/mails.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';
import { PointsService } from '../points/points.service.js';
import type { NotificationsService } from '../push/notifications.service.js';

import type { UpdateReferralSettingDto } from './dto/referral-setting.dto.js';
import { ReferralReportsService } from './referral-reports.service.js';
import { syncReferralRewards } from './referral-rewards.js';
import { ReferralSettingsService } from './referral-settings.service.js';
import { ReferralsService } from './referrals.service.js';

const NOW = new Date('2026-12-15T04:00:00Z');
const refusedWith = (code: string, status = 400) => ({
  response: { code },
  status,
});

describe('推薦好友', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let coupons: CouponsService;
  let settings: ReferralSettingsService;
  let referrals: ReferralsService;
  let reports: ReferralReportsService;
  let rewards: CustomerRewardsService;
  const sendReward = vi.fn<MailsService['sendCustomerReward']>();
  const notify = vi.fn<NotificationsService['notify']>();

  const save = (setting: Partial<UpdateReferralSettingDto> = {}) =>
    settings.update({
      isEnabled: true,
      monthlyRewardLimit: 10,
      referredCouponId: 'first',
      referrerRewardType: 'points',
      referrerPoints: 100,
      ...setting,
    });

  const codeOf = async (userId: string) =>
    (await referrals.getMine(userId))!.code;

  const bind = async (userId: string, referrerId: string) =>
    referrals.bind(userId, await codeOf(referrerId));

  const walletOf = (userId: string) =>
    db.query.userCoupon.findMany({
      where: (table, { eq }) => eq(table.userId, userId),
      columns: { couponId: true, source: true },
    });

  const balance = async (userId: string) =>
    (
      await db.query.pointTransaction.findMany({
        where: (table, { eq }) => eq(table.userId, userId),
      })
    ).reduce((sum, { remainingPoints }) => sum + remainingPoints, 0);

  const sync = async (id: string) => {
    if (await db.transaction((tx) => syncReferralRewards(tx, [{ id }])))
      await rewards.onReferralReward();
  };

  const setStatus = async (id: string, status: string) => {
    await client.query(`update "order" set order_status = $2 where id = $1`, [
      id,
      status,
    ]);
    await sync(id);
  };

  // 出餐的首單；usesCoupon 為 false 時沒用推薦首單券
  const deliver = async (userId: string, usesCoupon = true) => {
    const id = randomUUID();
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, discount, payment_date, user_id, coupon_id)
       values ($1, '{}', 'pickup', '1', 'OrderDelivered', 'Cash', 'org', 200, $3, $4, $2, $5)`,
      [
        id,
        userId,
        usesCoupon ? 50 : null,
        NOW.toISOString(),
        usesCoupon ? 'first' : null,
      ],
    );
    if (usesCoupon)
      await client.query(
        `update user_coupon set order_id = $1, used_at = now() where user_id = $2 and source = 'referral' and coupon_id = 'first'`,
        [id, userId],
      );
    await sync(id);
    return id;
  };

  const linkLine = (userId: string, accountId: string) =>
    client.query(
      `insert into account (id, account_id, provider_id, user_id, updated_at) values ($1, $2, 'line', $3, now())`,
      [randomUUID(), accountId, userId],
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    settings = new ReferralSettingsService(db);
    referrals = new ReferralsService(db);
    reports = new ReferralReportsService(db);
    coupons = new CouponsService(db, {
      resolveOrderItems: () => Promise.resolve([]),
    } as unknown as OrderPricingService);
    rewards = new CustomerRewardsService(
      db,
      { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
      { sendCustomerReward: sendReward } as unknown as MailsService,
      { notify } as unknown as NotificationsService,
      new PointsService(
        db,
        {} as unknown as MailsService,
        new MemberTiersService(db),
      ),
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'A 店', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    sendReward.mockReset().mockResolvedValue(undefined);
    notify.mockReset();
    await client.exec(
      `delete from referral_setting;
       delete from "order";
       delete from "user";
       delete from new_customer_identity;
       delete from coupon;
       insert into "user" (id, name, email, first_name, email_verified, name_moderation_status) values
         ('ann', '王小安', 'ann@example.com', '小安', true, 'passed'),
         ('ben', 'ben', 'ben@example.com', 'ben', true, 'passed'),
         ('cat', 'cat', 'cat@example.com', 'cat', true, 'passed'),
         ('dan', 'dan', 'dan@example.com', 'dan', true, 'pending');
       insert into coupon (id, code, discount_type, discount_value, new_customer_only, is_claimable) values
         ('first', 'FRIEND50', 'fixed', 50, true, false),
         ('open', 'OPEN', 'fixed', 50, true, true),
         ('gift', 'GIFT', 'fixed', 30, false, false);`,
    );
  });

  describe('設定', () => {
    it('沒設定或關閉時整個功能不出現', async () => {
      await expect(settings.get()).resolves.toMatchObject({
        isEnabled: false,
        referredCoupon: null,
      });
      await expect(referrals.getMine('ann')).resolves.toBeNull();
      await expect(referrals.findOfferedCoupon()).resolves.toBeNull();

      await save();
      const code = await codeOf('ann');
      await save({ isEnabled: false });
      await expect(referrals.getMine('ann')).resolves.toBeNull();
      await expect(referrals.findPublic(code)).rejects.toMatchObject(
        refusedWith('codeNotFound', 404),
      );
      await expect(referrals.bind('ben', code)).rejects.toMatchObject(
        refusedWith('disabled'),
      );
    });

    it.each([
      ['gift', 'referredCouponNotNewCustomerOnly'],
      ['open', 'referredCouponShared'],
      ['missing', 'couponNotFound'],
    ])('首單券不能是 %s', async (referredCouponId, code) => {
      await expect(save({ referredCouponId })).rejects.toMatchObject({
        response: { code },
      });
    });

    it('推薦人的獎勵不能是限首次消費的券', async () => {
      await expect(
        save({ referrerRewardType: 'coupon', referrerCouponId: 'first' }),
      ).rejects.toMatchObject(refusedWith('rewardNewCustomerOnly'));
    });

    it('用在推薦的券不能刪除，首單券也不能直接輸入代碼', async () => {
      await save({ referrerRewardType: 'coupon', referrerCouponId: 'gift' });
      for (const id of ['first', 'gift'])
        await expect(coupons.remove(id)).rejects.toMatchObject(
          refusedWith('usedAsReward', 409),
        );
      await expect(
        coupons.getApplicableCoupon('org', 'FRIEND50', [], 'ben'),
      ).rejects.toMatchObject(refusedWith('walletOnly'));
    });
  });

  describe('綁定', () => {
    beforeEach(() => save());

    it('推薦碼固定，朋友看得到遮罩後的姓名與首單券', async () => {
      const code = await codeOf('ann');

      expect(code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
      await expect(codeOf('ann')).resolves.toBe(code);
      await expect(referrals.findOfferedCoupon()).resolves.toMatchObject({
        code: 'FRIEND50',
      });
      await expect(
        referrals.findPublic(` ${code.toLowerCase()} `),
      ).resolves.toMatchObject({
        code,
        coupon: { code: 'FRIEND50' },
        referrerName: '王*安',
      });
      await expect(
        referrals.findPublic(await codeOf('dan')),
      ).resolves.toMatchObject({ referrerName: null });
    });

    it('綁定當下拿到首單券，之後不能再綁', async () => {
      await bind('ben', 'ann');

      await expect(walletOf('ben')).resolves.toEqual([
        { couponId: 'first', source: 'referral' },
      ]);
      await expect(referrals.getMine('ben')).resolves.toMatchObject({
        canBind: false,
      });
      await expect(referrals.getMine('ann')).resolves.toMatchObject({
        referredCount: 1,
        rewardedCount: 0,
      });
      await expect(bind('ben', 'cat')).rejects.toMatchObject(
        refusedWith('alreadyReferred'),
      );
    });

    it('不能推薦自己、互相推薦或繞一圈', async () => {
      await expect(bind('ann', 'ann')).rejects.toMatchObject(
        refusedWith('ownCode'),
      );
      await bind('ben', 'ann');
      await bind('cat', 'ben');
      await expect(bind('ann', 'ben')).rejects.toMatchObject(
        refusedWith('circular'),
      );
      await expect(bind('ann', 'cat')).rejects.toMatchObject(
        refusedWith('circular'),
      );
      await expect(walletOf('ann')).resolves.toEqual([]);
    });

    it('推薦碼不存在或推薦人被停權時不能綁', async () => {
      await expect(referrals.bind('ben', 'NOTACODE')).rejects.toMatchObject(
        refusedWith('codeNotFound'),
      );
      const code = await codeOf('ann');
      await client.query(`update "user" set banned = true where id = 'ann'`);
      await expect(referrals.bind('ben', code)).rejects.toMatchObject(
        refusedWith('codeNotFound'),
      );
    });

    it('完成首次消費後不能綁', async () => {
      await deliver('ben', false);

      await expect(referrals.getMine('ben')).resolves.toMatchObject({
        canBind: false,
      });
      await expect(bind('ben', 'ann')).rejects.toMatchObject(
        refusedWith('firstPurchaseCompleted'),
      );
    });

    it('首單券發完時不能綁，也不留下推薦關係', async () => {
      await client.query(`update coupon set total_limit = 1`);
      const code = await codeOf('ann');
      await bind('ben', 'ann');

      await expect(referrals.findOfferedCoupon()).resolves.toBeNull();
      await expect(referrals.findPublic(code)).rejects.toMatchObject(
        refusedWith('codeNotFound', 404),
      );
      await expect(referrals.getMine('cat')).resolves.toMatchObject({
        canBind: false,
      });
      await expect(bind('cat', 'ann')).rejects.toMatchObject(
        refusedWith('couponUnavailable'),
      );
      await expect(referrals.getMine('ann')).resolves.toMatchObject({
        canBind: false,
        referredCount: 1,
      });
    });

    it('設定 LINE 後要先驗證，同一個 LINE 只能用在一個帳號', async () => {
      vi.stubEnv('LINE_CLIENT_ID', 'id');
      vi.stubEnv('LINE_CLIENT_SECRET', 'secret');

      await expect(referrals.getMine('ben')).resolves.toMatchObject({
        canBind: true,
        verificationRequired: true,
      });
      await expect(bind('ben', 'ann')).rejects.toMatchObject(
        refusedWith('verificationRequired'),
      );

      await linkLine('ben', 'U1');
      await bind('ben', 'ann');
      await client.exec(
        `delete from account; delete from "user" where id = 'ben'`,
      );
      await linkLine('cat', 'U1');
      await expect(bind('cat', 'ann')).rejects.toMatchObject(
        refusedWith('identityUsed'),
      );
    });
  });

  describe('推薦人的獎勵', () => {
    beforeEach(() => save());

    it('朋友首單用了首單券並出餐才發，重複同步不會多發', async () => {
      await bind('ben', 'ann');
      const id = await deliver('ben');
      await sync(id);

      await expect(balance('ann')).resolves.toBe(100);
      await expect(referrals.getMine('ann')).resolves.toMatchObject({
        rewardedCount: 1,
        rewardedThisMonth: 1,
      });
      expect(sendReward).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'ann' }),
        'issued',
        [expect.objectContaining({ points: 100, referral: true })],
      );
      expect(notify).not.toHaveBeenCalled();
    });

    it('首單沒用推薦的首單券時沒有獎勵', async () => {
      await bind('ben', 'ann');
      await deliver('ben', false);

      await expect(balance('ann')).resolves.toBe(0);
    });

    it('退回出餐或全額退款時收回，點數用掉就變成負數，重新出餐再發', async () => {
      await bind('ben', 'ann');
      const id = await deliver('ben');
      await client.query(
        `update point_transaction set remaining_points = 20 where user_id = 'ann'`,
      );

      await setStatus(id, 'OrderPickupAvailable');
      await expect(balance('ann')).resolves.toBe(-80);
      expect(sendReward).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'ann' }),
        'revoked',
        [expect.objectContaining({ referral: true })],
      );

      await setStatus(id, 'OrderDelivered');
      await expect(balance('ann')).resolves.toBe(20);

      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status) values ($1, $1, 150, 'full', 'manual', 'refunded')`,
        [id],
      );
      await sync(id);
      await expect(balance('ann')).resolves.toBe(-80);
      await expect(referrals.getMine('ann')).resolves.toMatchObject({
        rewardedCount: 0,
      });
    });

    it('優惠券獎勵標示為推薦好友', async () => {
      await save({ referrerRewardType: 'coupon', referrerCouponId: 'gift' });
      await bind('ben', 'ann');
      await deliver('ben');

      await expect(walletOf('ann')).resolves.toEqual([
        { couponId: 'gift', source: 'referral' },
      ]);
    });

    it('超過每月上限不發，朋友仍有首單券；下個月重新計算', async () => {
      await save({ monthlyRewardLimit: 1 });
      await bind('ben', 'ann');
      await bind('cat', 'ann');
      await bind('dan', 'ann');
      await deliver('ben');
      const capped = await deliver('cat');
      await expect(balance('ann')).resolves.toBe(100);

      vi.setSystemTime(new Date('2026-12-31T16:00:00Z'));
      await deliver('dan');
      await expect(balance('ann')).resolves.toBe(200);
      await sync(capped);
      await expect(balance('ann')).resolves.toBe(200);
    });

    it('關閉功能後，已經綁定的仍會發獎勵', async () => {
      await bind('ben', 'ann');
      await save({ isEnabled: false });
      await deliver('ben');

      await expect(balance('ann')).resolves.toBe(100);
    });

    it('朋友刪除帳號後獎勵與人數保留，之後退款仍會收回', async () => {
      await bind('ben', 'ann');
      const id = await deliver('ben');
      await client.query(`delete from "user" where id = 'ben'`);

      await expect(referrals.getMine('ann')).resolves.toMatchObject({
        referredCount: 1,
        rewardedCount: 1,
      });
      await setStatus(id, 'OrderReturned');
      await expect(balance('ann')).resolves.toBe(0);
    });
  });

  it('報表列出綁定、轉換、獎勵與各門市的首單折扣', async () => {
    await save();
    await bind('ben', 'ann');
    await bind('cat', 'ann');
    await deliver('ben');

    await expect(reports.getReport('2026-12')).resolves.toEqual({
      month: '2026-12',
      converted: 1,
      coupons: 0,
      points: 100,
      referred: 2,
      rewarded: 1,
      stores: [
        {
          currency: 'TWD',
          discount: '50.00',
          orders: 1,
          organizationId: 'org',
          organizationName: 'A 店',
        },
      ],
    });
    await expect(
      reports.getStoreReport('org', '2026-11'),
    ).resolves.toMatchObject({ discount: '0.00', orders: 0 });
  });
});
