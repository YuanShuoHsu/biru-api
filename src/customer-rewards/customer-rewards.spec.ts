import { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import { CustomerMilestonesService } from '../customer-serials/customer-milestones.service.js';
import { syncCustomerSerials } from '../customer-serials/customer-serials.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { LeaderboardSettlementService } from '../leaderboards/leaderboard-settlement.service.js';
import type { MailsService } from '../mails/mails.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import { PointsService } from '../points/points.service.js';
import type { NotificationsService } from '../push/notifications.service.js';

import { CustomerRewardSettingsService } from './customer-reward-settings.service.js';
import { CustomerRewardsService } from './customer-rewards.service.js';
import type { UpdateCustomerRewardSettingDto } from './dto/customer-reward-setting.dto.js';

const NOW = new Date('2026-12-31T16:10:00Z');

describe('排行榜與里程碑獎勵', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let settings: CustomerRewardSettingsService;
  let rewards: CustomerRewardsService;
  let settlements: LeaderboardSettlementService;
  let nextId = 0;
  const sendReward = vi.fn<MailsService['sendCustomerReward']>();
  const notify = vi.fn<NotificationsService['notify']>();

  const addOrder = async (
    userId: string,
    total: number,
    paymentDate = '2026-12-10T02:00:00Z',
  ) => {
    const id = `o${nextId++}`;
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, user_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', 'OrderDelivered', 'Cash', 'a', $2, $3::timestamptz at time zone 'UTC', $4)`,
      [id, total, paymentDate, userId],
    );
    return id;
  };

  const sync = (id: string, userId: string) =>
    db.transaction((tx) =>
      syncCustomerSerials(tx, [{ id, sellerId: 'a', userId }]),
    );

  const deliver = async (userId: string) => {
    const id = await addOrder(userId, 100);
    const notices = await sync(id, userId);
    await rewards.onCustomerMilestone({ notices });
    return id;
  };

  const refundInFull = async (id: string, userId: string) => {
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status) values ($1, $1, 100, 'full', 'manual', 'refunded')`,
      [id],
    );
    await rewards.onCustomerMilestone({ notices: await sync(id, userId) });
  };

  const save = (
    organizationId: string | null,
    setting: Partial<UpdateCustomerRewardSettingDto>,
  ) =>
    settings.update(organizationId, {
      milestoneNoticeRemaining: 10,
      leaderboardRewards: [],
      milestoneRewards: [],
      ...setting,
    });

  const balance = async (userId: string) =>
    (
      await db
        .select()
        .from(schema.pointTransaction)
        .where(eq(schema.pointTransaction.userId, userId))
    ).reduce((sum, { remainingPoints }) => sum + remainingPoints, 0);

  const grants = () =>
    db
      .select()
      .from(schema.customerRewardGrant)
      .orderBy(
        asc(schema.customerRewardGrant.points),
        asc(schema.customerRewardGrant.userId),
      );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('a', 'A 店', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name, email_verified) values
         ('amy', 'amy', 'amy@example.com', 'amy', true),
         ('bob', 'bob', 'bob@example.com', 'bob', true),
         ('cara', 'cara', 'cara@example.com', 'cara', true),
         ('dan', 'dan', 'dan@example.com', 'dan', false);
       insert into coupon (id, code, discount_type, discount_value, applicable_organization_ids, new_customer_only) values
         ('store', 'STORE', 'fixed', 50, '{a}', false),
         ('brand', 'BRAND', 'fixed', 50, null, false),
         ('new', 'NEW', 'fixed', 50, '{a}', true);`,
    );
    settings = new CustomerRewardSettingsService(db);
    settlements = new LeaderboardSettlementService(db);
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
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    sendReward.mockReset().mockResolvedValue(undefined);
    notify
      .mockReset()
      .mockImplementation(async (_, { email }) => void (await email?.()));
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await client.exec(
      `delete from customer_reward_setting; delete from customer_reward_grant; delete from user_coupon;
       delete from point_transaction; delete from customer_milestone; delete from customer_serial;
       delete from leaderboard_settlement; delete from refund; delete from "order";
       update coupon set is_active = true;`,
    );
  });

  it('整份取代設定，沒變的列保留；沒設定過時為預設值', async () => {
    await expect(settings.get('a')).resolves.toEqual({
      id: 'a',
      milestoneNoticeRemaining: 10,
      leaderboardRewards: [],
      milestoneRewards: [],
    });
    const first = await save('a', {
      leaderboardRewards: [
        { board: 'spending', maxRank: 3, type: 'points', points: 100 },
        { board: 'spending', maxRank: 1, type: 'coupon', couponId: 'store' },
      ],
      milestoneRewards: [{ serial: 100, type: 'points', points: 500 }],
    });
    expect(first).toMatchObject({
      leaderboardRewards: [
        { maxRank: 1, type: 'coupon', couponCode: 'STORE', issuable: true },
        { maxRank: 3, type: 'points', points: 100, issuable: true },
      ],
      milestoneRewards: [{ serial: 100, points: 500 }],
    });

    await client.exec(`update coupon set is_active = false where id = 'store'`);
    const second = await save('a', {
      milestoneNoticeRemaining: 5,
      leaderboardRewards: [
        { board: 'spending', maxRank: 1, type: 'coupon', couponId: 'store' },
        { board: 'spending', maxRank: 3, type: 'points', points: 200 },
      ],
    });
    expect(second).toEqual({
      id: 'a',
      milestoneNoticeRemaining: 5,
      leaderboardRewards: [
        { ...first.leaderboardRewards[0], issuable: false },
        { ...first.leaderboardRewards[1], points: 200 },
      ],
      milestoneRewards: [],
    });
    await expect(settings.get(null)).resolves.toMatchObject({
      id: 'brand',
      leaderboardRewards: [],
    });
  });

  it('門市只能用自己店專屬的優惠券，新客優惠與找不到的券都不行', async () => {
    const withCoupon = (organizationId: string | null, couponId: string) =>
      save(organizationId, {
        milestoneRewards: [{ serial: 1, type: 'coupon', couponId }],
      });

    await expect(withCoupon('a', 'brand')).rejects.toMatchObject({
      response: { code: 'notGrantable' },
    });
    await expect(withCoupon('a', 'new')).rejects.toMatchObject({
      response: { code: 'rewardNewCustomerOnly' },
    });
    await expect(withCoupon('a', 'gone')).rejects.toMatchObject({
      response: { code: 'couponNotFound' },
    });
    await expect(withCoupon(null, 'brand')).resolves.toMatchObject({
      milestoneRewards: [{ couponCode: 'BRAND' }],
    });
  });

  it('月榜照名次對應的那一級發，名額固定，同分由先達到的遞補', async () => {
    await save('a', {
      leaderboardRewards: [
        { board: 'spending', maxRank: 1, type: 'points', points: 300 },
        { board: 'spending', maxRank: 3, type: 'points', points: 100 },
      ],
    });
    await addOrder('amy', 500);
    await addOrder('dan', 200, '2026-12-20T02:00:00Z');
    await addOrder('cara', 200, '2026-12-12T02:00:00Z');
    await addOrder('bob', 200, '2026-12-11T02:00:00Z');

    await settlements.settlePreviousMonth();
    await settlements.settlePreviousMonth();
    await expect(rewards.issuePending()).resolves.toBe(3);
    await expect(rewards.issuePending()).resolves.toBe(0);

    await expect(grants()).resolves.toMatchObject([
      { points: 100, userId: 'bob' },
      { points: 100, userId: 'cara' },
      { points: 300, userId: 'amy' },
    ]);
    await expect(
      db
        .select()
        .from(schema.pointTransaction)
        .orderBy(asc(schema.pointTransaction.userId)),
    ).resolves.toMatchObject([
      {
        adjustedBy: null,
        note: '2026-12 月榜獎勵',
        organizationId: 'a',
        points: 300,
        remainingPoints: 300,
        type: 'adjust',
        userId: 'amy',
      },
      { userId: 'bob' },
      { userId: 'cara' },
    ]);
  });

  it('同一位會員的獎勵合成一封信，寄失敗會重寄，email 沒驗證的不寄', async () => {
    const top = {
      board: 'spending' as const,
      maxRank: 2,
      type: 'points' as const,
      points: 10,
    };
    await save('a', { leaderboardRewards: [top] });
    await save(null, { leaderboardRewards: [{ ...top, points: 20 }] });
    await addOrder('amy', 500);
    await addOrder('dan', 200);
    await settlements.settlePreviousMonth();
    sendReward.mockRejectedValueOnce(new Error('smtp down'));
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await rewards.processPending();
    await rewards.processPending();
    await rewards.processPending();

    expect(sendReward).toHaveBeenCalledTimes(2);
    const [recipient, kind, sent] = sendReward.mock.lastCall!;
    expect(recipient).toMatchObject({ email: 'amy@example.com' });
    expect(kind).toBe('issued');
    expect(sent.toSorted((a, b) => a.points! - b.points!)).toEqual([
      {
        board: 'spending',
        couponCode: null,
        organizationName: 'A 店',
        period: '2026-12',
        points: 10,
        rank: 1,
      },
      {
        board: 'spending',
        couponCode: null,
        organizationName: null,
        period: '2026-12',
        points: 20,
        rank: 1,
      },
    ]);
  });

  it('達到里程碑立刻發獎並通知，全額退款收回：已用掉的點數記為欠點，沒用的券作廢', async () => {
    await save('a', {
      milestoneRewards: [{ serial: 1, type: 'points', points: 100 }],
    });
    await save(null, {
      milestoneRewards: [{ serial: 1, type: 'coupon', couponId: 'brand' }],
    });

    const id = await deliver('amy');
    await expect(balance('amy')).resolves.toBe(100);
    await expect(db.select().from(schema.userCoupon)).resolves.toMatchObject([
      { couponId: 'brand', source: 'customerReward', userId: 'amy' },
    ]);
    expect(notify).toHaveBeenCalledWith(
      { orderId: id },
      expect.objectContaining({
        push: expect.objectContaining({
          path: '/auth/coupons',
        }) as unknown,
      }),
    );
    expect(sendReward).toHaveBeenCalledTimes(1);
    await expect(
      new CustomerMilestonesService(db).listRecords('a'),
    ).resolves.toMatchObject([
      { reward: { issuedAt: NOW, revokedAt: null } },
      { reward: { issuedAt: NOW, revokedAt: null } },
    ]);

    await client.exec(`update point_transaction set remaining_points = 30`);
    await refundInFull(id, 'amy');

    await expect(balance('amy')).resolves.toBe(-70);
    await expect(db.select().from(schema.userCoupon)).resolves.toEqual([]);
    expect(sendReward).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'amy' }),
      'revoked',
      expect.arrayContaining([expect.objectContaining({ serial: 1 })]),
    );

    await deliver('bob');
    await expect(balance('bob')).resolves.toBe(100);
    await expect(grants()).resolves.toHaveLength(4);
  });

  it('沒設定獎勵只記得主；設定之後不補發', async () => {
    await deliver('amy');
    await save('a', {
      milestoneRewards: [{ serial: 1, type: 'points', points: 100 }],
    });
    await rewards.processPending();

    await expect(grants()).resolves.toEqual([]);
    await expect(
      new CustomerMilestonesService(db).listRecords('a'),
    ).resolves.toMatchObject([{ reward: null }, { reward: null }]);
  });

  it('優惠券停用時先留著，恢復後補發', async () => {
    await save('a', {
      milestoneRewards: [{ serial: 1, type: 'coupon', couponId: 'store' }],
    });
    await client.exec(`update coupon set is_active = false where id = 'store'`);
    const warned = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await deliver('amy');
    expect(warned).toHaveBeenCalled();
    expect(sendReward).not.toHaveBeenCalled();
    await expect(grants()).resolves.toMatchObject([{ issuedAt: null }]);

    await client.exec(`update coupon set is_active = true where id = 'store'`);
    await rewards.processPending();
    await expect(db.select().from(schema.userCoupon)).resolves.toMatchObject([
      { couponId: 'store', userId: 'amy' },
    ]);
    expect(sendReward).toHaveBeenCalledTimes(1);
  });

  it('提醒門檻照設定，0 為不提醒', async () => {
    const noticesAt = async (last: number, remaining: number) => {
      await client.exec(
        `delete from customer_milestone; delete from customer_serial;
         insert into customer_serial (id, organization_id, serial, issued_at, user_id) values
           ('last', 'a', ${last}, now(), 'dan'), ('brand', null, 11, now(), 'dan');`,
      );
      await save('a', { milestoneNoticeRemaining: remaining });
      return sync(await addOrder('amy', 100), 'amy');
    };

    await expect(noticesAt(94, 5)).resolves.toMatchObject([
      { kind: 'approaching', organizationId: 'a', remaining: 5, serial: 100 },
    ]);
    await expect(noticesAt(89, 5)).resolves.toEqual([]);
    await expect(noticesAt(89, 0)).resolves.toEqual([]);
  });
});
