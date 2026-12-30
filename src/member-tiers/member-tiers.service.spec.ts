import { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import {
  memberTierHistory,
  memberTierStatus,
  type MemberTier,
} from '../db/schema/member-tiers.js';
import { pointTransaction } from '../db/schema/points.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { toExpiresAt } from '../points/point-expiry.js';

import { MemberTiersService } from './member-tiers.service.js';
import {
  MEMBER_TIER_RETENTION_POINTS,
  MEMBER_TIER_THRESHOLDS,
  MEMBER_TIERS,
  tierRank,
} from './member-tiers.js';

const USER = 'amy';
const NOW = new Date('2026-12-02T04:00:00Z');
const IN_WINDOW = new Date('2027-06-01T15:59:59.999Z');
const OUT_OF_WINDOW = new Date('2026-12-01T15:59:59.999Z');
const AFTER_EXPIRY = new Date('2027-11-30T15:59:59.999Z');

describe('MemberTiersService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: MemberTiersService;
  let nextId = 0;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new MemberTiersService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await client.exec('truncate point_transaction, "user" cascade');
    for (const id of [USER, 'bob'])
      await client.query(
        `insert into "user" (id, name, email, first_name) values ($1, $1, $2, $1)`,
        [id, `${id}@example.com`],
      );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const addPoints = (
    points: number,
    {
      expiresAt = IN_WINDOW as Date | null,
      type = 'earn' as 'adjust' | 'earn' | 'redeem' | 'revoke',
      userId = USER,
    } = {},
  ) =>
    db.insert(pointTransaction).values({
      id: `t${nextId++}`,
      expiresAt,
      points,
      remainingPoints: Math.max(points, 0),
      type,
      userId,
    });

  const setStatus = (
    tier: MemberTier,
    expiresAt: Date,
    userId = USER,
    qualifiedAt = new Date('2026-01-01T00:00:00Z'),
  ) =>
    db
      .insert(memberTierStatus)
      .values({ expiresAt, qualifiedAt, tier, userId });

  const statusOf = async (userId = USER) =>
    (
      await db
        .select()
        .from(memberTierStatus)
        .where(eq(memberTierStatus.userId, userId))
    )[0];

  const history = async () =>
    (await db.select().from(memberTierHistory)).map(
      ({ fromTier, reason, toTier, userId }) =>
        `${userId}:${fromTier}>${toTier}:${reason}`,
    );

  const issuedCoupons = async () =>
    (
      await db
        .select()
        .from(userCoupon)
        .where(eq(userCoupon.userId, USER))
        .orderBy(asc(userCoupon.createdAt), asc(userCoupon.memberTier))
    ).map(({ couponId, memberTier }) => `${memberTier}:${couponId}`);

  const upgrade = (userId = USER) =>
    db.transaction((tx) => service.upgrade(tx as unknown as DrizzleDB, userId));
  const refund = (removedPoints: number, expiresAt = IN_WINDOW) =>
    db.transaction((tx) =>
      service.reassessAfterRefund(tx as unknown as DrizzleDB, USER, [
        { expiresAt, points: -removedPoints },
      ]),
    );

  describe('getMine', () => {
    it('註冊後沒有狀態列就是 starter，距 bronze 40 點', async () => {
      await expect(service.getMine(USER)).resolves.toEqual({
        tier: 'starter',
        name: 'starter',
        starterName: 'starter',
        expiresAt: null,
        qualifyingPoints: 0,
        nextTier: 'bronze',
        nextTierName: 'bronze',
        nextTierGift: 'freeDrink',
        pointsToNextTier: 40,
        pointsToRetain: null,
        amountPerPoint: 50,
        amountToRetain: null,
        currency: 'TWD',
        gifts: [
          {
            tier: 'bronze',
            name: 'bronze',
            requiredPoints: 40,
            retentionPoints: 40,
            renewalGift: null,
          },
          {
            tier: 'silver',
            name: 'silver',
            requiredPoints: 100,
            retentionPoints: 60,
            renewalGift: 'discount',
          },
          {
            tier: 'gold',
            name: 'gold',
            requiredPoints: 200,
            retentionPoints: 100,
            renewalGift: 'freeDrink',
          },
        ],
        giftValidDays: 90,
        renewalDiscount: 50,
      });
    });

    it('只算 12 個月內 earn 減 revoke，不含兌換、調整與他人的點數', async () => {
      await addPoints(80);
      await addPoints(-10, { type: 'revoke' });
      await addPoints(-50, { type: 'redeem' });
      await addPoints(30, { type: 'adjust' });
      await addPoints(40, { expiresAt: OUT_OF_WINDOW });
      await addPoints(40, { expiresAt: null });
      await addPoints(500, { userId: 'bob' });
      await setStatus('bronze', IN_WINDOW);

      await expect(service.getMine(USER)).resolves.toMatchObject({
        tier: 'bronze',
        expiresAt: IN_WINDOW,
        qualifyingPoints: 70,
        nextTier: 'silver',
        nextTierName: 'silver',
        pointsToNextTier: 30,
        pointsToRetain: 40,
      });
    });

    it('保級還差的點數以資格到期時仍有效的點數計算', async () => {
      await addPoints(100);
      await addPoints(40, { expiresAt: AFTER_EXPIRY });
      await setStatus('gold', IN_WINDOW);

      await expect(service.getMine(USER)).resolves.toMatchObject({
        tier: 'gold',
        qualifyingPoints: 140,
        nextTier: null,
        nextTierName: null,
        pointsToNextTier: null,
        pointsToRetain: 60,
      });
    });

    it('保級從取得等級的隔天起重新累積', async () => {
      await addPoints(200);
      await upgrade();

      await expect(service.getMine(USER)).resolves.toMatchObject({
        pointsToRetain: 100,
      });
    });

    it.each([
      ['剩 30 天', '2027-01-01T15:59:59.999Z', 40, 3_000],
      ['還有 31 天', '2027-01-02T15:59:59.999Z', 40, null],
      ['已達保級條件', '2027-01-01T15:59:59.999Z', 100, null],
      ['已到期', '2026-12-01T15:59:59.999Z', 40, null],
    ])(
      '到期前 30 天內還沒達標才提示要再消費多少：%s',
      async (_, expiresAt, points, amountToRetain) => {
        await addPoints(points, {
          expiresAt: new Date('2027-06-01T15:59:59.999Z'),
        });
        await setStatus('gold', new Date(expiresAt));

        await expect(service.getMine(USER)).resolves.toMatchObject({
          amountToRetain,
        });
      },
    );

    it('保級還差的點數不為負', async () => {
      await addPoints(200, { expiresAt: AFTER_EXPIRY });
      await setStatus('gold', IN_WINDOW);

      await expect(service.getMine(USER)).resolves.toMatchObject({
        pointsToRetain: 0,
      });
    });
  });

  describe('upgrade', () => {
    it('未達 40 點維持 starter', async () => {
      await addPoints(39);

      await upgrade();

      expect(await statusOf()).toBeUndefined();
      expect(await history()).toEqual([]);
    });

    it('達 40 點升 bronze，資格自今天起 12 個月', async () => {
      await addPoints(40);

      await upgrade();

      expect(await statusOf()).toMatchObject({
        tier: 'bronze',
        qualifiedAt: NOW,
        expiresAt: toExpiresAt(NOW),
      });
      expect(await history()).toEqual(['amy:starter>bronze:qualified']);
    });

    it('一次達 200 點直接從 starter 升到 gold', async () => {
      await addPoints(200);

      await upgrade();

      expect((await statusOf())?.tier).toBe('gold');
      expect(await history()).toEqual(['amy:starter>gold:qualified']);
    });

    it('已在該等級時不延長資格期限', async () => {
      await addPoints(50);
      await setStatus('bronze', IN_WINDOW);

      await upgrade();

      expect((await statusOf())?.expiresAt).toEqual(IN_WINDOW);
      expect(await history()).toEqual([]);
    });

    it('舊點數滑出 12 個月時資格期間內不降級', async () => {
      await addPoints(100, { expiresAt: OUT_OF_WINDOW });
      await setStatus('silver', IN_WINDOW);

      await upgrade();

      expect((await statusOf())?.tier).toBe('silver');
    });
  });

  describe('reassessAfterRefund', () => {
    it('兌換點數不會降級', async () => {
      await addPoints(100);
      await addPoints(-100, { type: 'redeem' });
      await setStatus('silver', IN_WINDOW);

      await refund(0);

      expect((await statusOf())?.tier).toBe('silver');
      expect(await history()).toEqual([]);
    });

    it('收回讓點數從達標變成未達標時立即降到對應等級並重新起算', async () => {
      await addPoints(100);
      await addPoints(-50, { type: 'revoke' });
      await setStatus('silver', IN_WINDOW);

      await refund(50);

      expect(await statusOf()).toMatchObject({
        tier: 'bronze',
        qualifiedAt: NOW,
        expiresAt: toExpiresAt(NOW),
      });
      expect(await history()).toEqual(['amy:silver>bronze:refund']);
    });

    it('收回到 40 點以下時可從 gold 跨級降回 starter 並刪除狀態列', async () => {
      await addPoints(200);
      await addPoints(-200, { type: 'revoke' });
      await setStatus('gold', IN_WINDOW);

      await refund(200);

      expect(await statusOf()).toBeUndefined();
      expect(await history()).toEqual(['amy:gold>starter:refund']);
    });

    it('資格未到期時舊點數已滑出，與升級無關的小額退款不降級', async () => {
      await addPoints(100, { expiresAt: OUT_OF_WINDOW });
      await addPoints(10);
      await addPoints(-10, { type: 'revoke' });
      await setStatus('silver', IN_WINDOW);

      await refund(10);

      expect((await statusOf())?.tier).toBe('silver');
      expect(await history()).toEqual([]);
    });

    it('退掉讓他升級的大額訂單仍會降級', async () => {
      await addPoints(40, { expiresAt: OUT_OF_WINDOW });
      await addPoints(100);
      await addPoints(-100, { type: 'revoke' });
      await setStatus(
        'silver',
        IN_WINDOW,
        USER,
        new Date('2026-06-01T00:00:00Z'),
      );

      await refund(100);

      expect((await statusOf())?.tier).toBe('bronze');
      expect(await history()).toEqual(['amy:silver>bronze:refund']);
    });

    it('升級後退掉那筆訂單就降回原等級', async () => {
      await addPoints(40);
      await upgrade();
      await addPoints(-40, { type: 'revoke' });

      await refund(40);

      expect(await statusOf()).toBeUndefined();
      expect(await history()).toEqual([
        'amy:starter>bronze:qualified',
        'amy:bronze>starter:refund',
      ]);
    });

    it('到期降一級得到的寬限等級，之後的退款不再降級', async () => {
      await addPoints(30);
      await setStatus('silver', OUT_OF_WINDOW);
      await service.expireDue();
      await addPoints(-5, { type: 'revoke' });

      await refund(5);

      expect((await statusOf())?.tier).toBe('bronze');
      expect(await history()).toEqual(['amy:silver>bronze:expired']);
    });

    it('資格起算前就已到期的點數與收回都不計入', async () => {
      const beforeQualified = new Date('2026-05-31T15:59:59.999Z');
      await addPoints(100, { expiresAt: beforeQualified });
      await addPoints(140);
      await addPoints(-100, { type: 'revoke' });
      await setStatus(
        'silver',
        IN_WINDOW,
        USER,
        new Date('2026-06-01T00:00:00Z'),
      );

      await refund(500, beforeQualified);

      expect((await statusOf())?.tier).toBe('silver');

      await refund(100);

      expect((await statusOf())?.tier).toBe('bronze');
    });

    it('starter 不重評', async () => {
      await addPoints(100);

      await refund(10);

      expect(await statusOf()).toBeUndefined();
      expect(await history()).toEqual([]);
    });
  });

  describe('升級禮', () => {
    const gifts = async () =>
      (
        await db
          .select()
          .from(userCoupon)
          .where(eq(userCoupon.userId, USER))
          .orderBy(asc(userCoupon.memberTier))
      ).map(({ memberTier, revokedAt, usedAt }) =>
        [memberTier, usedAt && 'used', revokedAt && 'revoked']
          .filter(Boolean)
          .join(':'),
      );
    const markUsed = (memberTier: MemberTier) =>
      db
        .update(userCoupon)
        .set({ usedAt: new Date() })
        .where(eq(userCoupon.memberTier, memberTier));
    const revokePoints = async (points: number) => {
      await addPoints(-points, { type: 'revoke' });
      await refund(points);
    };

    it('升級送一張免費飲品券，含升級日後 90 天內有效', async () => {
      await addPoints(40);

      await upgrade();
      await upgrade();

      await expect(
        db.query.userCoupon.findMany({ with: { coupon: true } }),
      ).resolves.toMatchObject([
        {
          coupon: { freeDrink: true, issueTrigger: 'memberTier' },
          expiresAt: new Date('2027-03-02T16:00:00Z'),
          memberTier: 'bronze',
          source: 'memberTier',
          usedAt: null,
          userId: USER,
        },
      ]);
    });

    it('一次跨多級時，經過的每一級各送一張', async () => {
      await addPoints(200);

      await upgrade();

      expect(await gifts()).toEqual(['bronze', 'silver', 'gold']);
    });

    it('到期降級不收回，12 個月內升回同一級不再送，滿 12 個月後改送保級的禮', async () => {
      await addPoints(100);
      await upgrade();
      const downgrade = async () => {
        await db
          .update(memberTierStatus)
          .set({ expiresAt: OUT_OF_WINDOW, tier: 'silver' });
        await db.delete(pointTransaction);
        await service.expireDue();
      };

      await downgrade();
      expect((await statusOf())?.tier).toBe('bronze');
      await addPoints(100, { expiresAt: new Date('2029-01-01T00:00:00Z') });
      await upgrade();
      expect((await statusOf())?.tier).toBe('silver');
      expect(await gifts()).toEqual(['bronze', 'silver']);

      await downgrade();
      vi.setSystemTime(new Date('2027-12-03T04:00:00Z'));
      await addPoints(100, { expiresAt: new Date('2029-01-01T00:00:00Z') });
      await upgrade();
      expect(await gifts()).toEqual(['bronze', 'silver', 'silver']);
      expect(await issuedCoupons()).toEqual([
        'bronze:member-tier-gift',
        'silver:member-tier-gift',
        'silver:member-tier-renewal-discount',
      ]);
    });

    it('退款降級時收回那一級沒用過的，保留仍達標的', async () => {
      await addPoints(100);
      await upgrade();

      await revokePoints(50);

      expect(await gifts()).toEqual(['bronze']);

      await addPoints(50);
      await upgrade();

      expect(await gifts()).toEqual(['bronze', 'silver']);
    });

    it('退款降級時已用掉的不追回，只標記；再升級就取消標記，不重複送', async () => {
      await addPoints(40);
      await upgrade();
      await markUsed('bronze');

      await revokePoints(40);
      expect(await gifts()).toEqual(['bronze:used:revoked']);

      await addPoints(40);
      await upgrade();
      expect(await gifts()).toEqual(['bronze:used']);
    });

    it('退款降級時過期的留著，12 個月內再升級不重送', async () => {
      await addPoints(40);
      await upgrade();
      await db.update(userCoupon).set({ expiresAt: OUT_OF_WINDOW });

      await revokePoints(40);
      await addPoints(40);
      await upgrade();

      expect(await gifts()).toEqual(['bronze']);
    });

    it('代碼已被別張優惠券用掉時改用別的代碼', async () => {
      await client.exec(`
        truncate coupon cascade;
        insert into coupon (id, code, discount_type, discount_value) values ('taken', 'freedrink', 'fixed', 10);
      `);
      await addPoints(40);

      await upgrade();

      const [{ coupon }] = await db.query.userCoupon.findMany({
        with: { coupon: true },
      });
      expect(coupon.code).toMatch(/^FREEDRINK-[0-9A-F]{6}$/);
    });
  });

  describe('每年剛好保級、差 1 個再補回與各種重複領法', () => {
    const DAY = 24 * 60 * 60 * 1000;

    const earn = async (points: number) => {
      await addPoints(points, { expiresAt: toExpiresAt(new Date()) });
      await upgrade();
    };
    const wait = (days: number) => vi.setSystemTime(Date.now() + days * DAY);
    const toExpiry = async () => {
      vi.setSystemTime((await statusOf()).expiresAt.getTime() + 1);
      await service.expireDue();
    };

    // 分四次消費：一次買齊的話，兩次會落在同一個 12 個月裡而升到更高一級
    const earnInQuarters = async (points: number) => {
      const quarter = Math.ceil(points / 4);
      for (const lot of [quarter, quarter, quarter, points - quarter * 3]) {
        wait(90);
        await earn(lot);
      }
    };
    const spendYears = async (tier: MemberTier, points: number) => {
      await earnInQuarters(MEMBER_TIER_THRESHOLDS[tier]);
      expect((await statusOf())?.tier).toBe(tier);
      for (let year = 0; year < 3; year++) {
        await earnInQuarters(points);
        await toExpiry();
        if (points < MEMBER_TIER_RETENTION_POINTS[tier]) {
          expect((await statusOf())?.tier).not.toBe(tier);
          wait(1);
          await earn(MEMBER_TIER_THRESHOLDS[tier] - points);
        }
        expect((await statusOf())?.tier).toBe(tier);
      }
    };

    it.each<[MemberTier, string[]]>([
      ['bronze', []],
      ['silver', Array(3).fill('silver:member-tier-renewal-discount')],
      ['gold', Array(3).fill('gold:member-tier-gift')],
    ])(
      '%s：每年剛好保級，和每年差 1 個、降級隔天買到升回，拿到的一樣多',
      async (tier, renewals) => {
        const first = MEMBER_TIERS.slice(1, tierRank(tier) + 1).map(
          (reached) => `${reached}:member-tier-gift`,
        );

        await spendYears(tier, MEMBER_TIER_RETENTION_POINTS[tier]);
        expect(await issuedCoupons()).toEqual([...first, ...renewals]);

        await client.exec(
          'truncate point_transaction, member_tier_status, member_tier_history, user_coupon cascade',
        );
        await spendYears(tier, MEMBER_TIER_RETENTION_POINTS[tier] - 1);
        expect(await issuedCoupons()).toEqual([...first, ...renewals]);
      },
    );

    it('升級用過的點數不能再拿來保級，保級用過的也不能再用一次', async () => {
      await earn(200);
      await toExpiry();
      expect((await statusOf())?.tier).toBe('silver');
      expect(await issuedCoupons()).toHaveLength(3);

      await earn(200);
      expect(await issuedCoupons()).toHaveLength(4);
      wait(300);
      await earn(100);
      await toExpiry();
      expect((await statusOf())?.tier).toBe('gold');
      expect(await issuedCoupons()).toHaveLength(5);

      await toExpiry();
      expect((await statusOf())?.tier).toBe('silver');
      expect(await issuedCoupons()).toHaveLength(5);
    });

    it('到期當天最後一刻達標算保級，只送一次', async () => {
      await earn(200);
      vi.setSystemTime((await statusOf()).expiresAt.getTime() - 1);
      await earn(100);
      await service.expireDue();
      expect(await issuedCoupons()).toHaveLength(3);

      await toExpiry();
      await service.expireDue();
      expect((await statusOf())?.tier).toBe('gold');
      expect(await issuedCoupons()).toHaveLength(4);
    });

    it('保級禮用掉後靠退款降級再買回來，12 個月內不重送', async () => {
      await earn(200);
      wait(200);
      await earn(100);
      await toExpiry();
      await db.update(userCoupon).set({ usedAt: new Date() });
      const issued = await issuedCoupons();
      const expiresAt = new Date((await statusOf()).expiresAt.getTime() - DAY);

      for (const points of [101, 1, 1]) {
        wait(7);
        await addPoints(-1, { expiresAt, type: 'revoke' });
        await refund(1, expiresAt);
        expect((await statusOf())?.tier).not.toBe('gold');
        await earn(points);
        expect((await statusOf())?.tier).toBe('gold');
      }

      expect(await issuedCoupons()).toEqual(issued);
    });

    it('保級後退款降級，沒用過的保級禮收回', async () => {
      await earn(200);
      wait(200);
      const expiresAt = toExpiresAt(new Date());
      await earn(200);
      await toExpiry();
      expect(await issuedCoupons()).toHaveLength(4);

      await addPoints(-200, { expiresAt, type: 'revoke' });
      await refund(200, expiresAt);

      expect((await statusOf())?.tier).toBe('silver');
      expect(await issuedCoupons()).toEqual([
        'bronze:member-tier-gift',
        'silver:member-tier-gift',
        'gold:member-tier-gift',
      ]);
    });

    it('保級後才升級，退掉升級的訂單時回到保住的等級，保級禮留著', async () => {
      await earn(100);
      wait(300);
      await earn(60);
      await toExpiry();
      const issued = await issuedCoupons();
      expect(issued.at(-1)).toBe('silver:member-tier-renewal-discount');

      wait(10);
      const expiresAt = toExpiresAt(new Date());
      await earn(140);
      expect((await statusOf())?.tier).toBe('gold');
      await addPoints(-140, { expiresAt, type: 'revoke' });
      await refund(140, expiresAt);

      expect((await statusOf())?.tier).toBe('silver');
      expect(await issuedCoupons()).toEqual(issued);
    });
  });

  describe('expireDue', () => {
    it('到期仍達門檻時續 12 個月並寫入歷程', async () => {
      await addPoints(100);
      await setStatus('silver', OUT_OF_WINDOW);

      await expect(service.expireDue()).resolves.toEqual({
        downgraded: 0,
        failed: 0,
      });

      expect(await statusOf()).toMatchObject({
        tier: 'silver',
        qualifiedAt: NOW,
        expiresAt: toExpiresAt(NOW),
      });
      expect(await history()).toEqual(['amy:silver>silver:retained']);
    });

    it.each<[MemberTier, number, MemberTier]>([
      ['bronze', 40, 'bronze'],
      ['silver', 60, 'silver'],
      ['silver', 59, 'bronze'],
      ['gold', 100, 'gold'],
      ['gold', 99, 'silver'],
    ])(
      '保級只要這一級與前一級門檻的差：%s 賺到 %i 點到期後是 %s',
      async (tier, points, settled) => {
        await addPoints(points);
        await setStatus(tier, OUT_OF_WINDOW);

        await service.expireDue();

        expect((await statusOf())?.tier).toBe(settled);
      },
    );

    it('到期未達門檻時只降一級並重新起算', async () => {
      await setStatus('gold', OUT_OF_WINDOW);

      await expect(service.expireDue()).resolves.toEqual({
        downgraded: 1,
        failed: 0,
      });

      expect(await statusOf()).toMatchObject({
        tier: 'silver',
        expiresAt: toExpiresAt(NOW),
      });
      expect(await history()).toEqual(['amy:gold>silver:expired']);
    });

    it('bronze 到期未達門檻降回 starter 並刪除狀態列', async () => {
      await addPoints(39);
      await setStatus('bronze', OUT_OF_WINDOW);

      await service.expireDue();

      expect(await statusOf()).toBeUndefined();
      expect(await history()).toEqual(['amy:bronze>starter:expired']);
    });

    it('只處理已到期的會員', async () => {
      await setStatus('silver', OUT_OF_WINDOW);
      await setStatus('silver', IN_WINDOW, 'bob');

      await service.expireDue();

      expect((await statusOf('bob'))?.expiresAt).toEqual(IN_WINDOW);
      expect(await history()).toEqual(['amy:silver>bronze:expired']);
    });

    it('一位會員評定失敗時記錄並繼續處理其他會員', async () => {
      await setStatus('silver', OUT_OF_WINDOW);
      await setStatus('silver', OUT_OF_WINDOW, 'bob');
      const transaction = vi
        .spyOn(db, 'transaction')
        .mockRejectedValueOnce(new Error('db down'));
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      try {
        await expect(service.expireDue()).resolves.toEqual({
          downgraded: 1,
          failed: 1,
        });
        expect(logged).toHaveBeenCalledTimes(1);
      } finally {
        transaction.mockRestore();
        logged.mockRestore();
      }
    });
  });
});
