import { PGlite } from '@electric-sql/pglite';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { LeaderboardQueryDto } from './dto/leaderboard-query.dto.js';
import { LeaderboardsService } from './leaderboards.service.js';

const NOW = new Date('2026-12-15T04:00:00Z');

describe('LeaderboardsService', () => {
  let client: PGlite;
  let service: LeaderboardsService;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let nextId = 0;

  const addOrder = async (
    userId: string | null,
    total: number,
    paymentDate: string,
    {
      orderStatus = 'OrderDelivered',
      sellerId = 'a',
      prepaidPlanId = null as string | null,
      refunds = [] as { amount: number; status: string; scope?: string }[],
    } = {},
  ) => {
    const id = `o${nextId++}`;
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, user_id, prepaid_plan_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', $3, $4, $5::timestamptz at time zone 'UTC', $6, $7)`,
      [id, orderStatus, sellerId, total, paymentDate, userId, prepaidPlanId],
    );
    for (const { amount, status, scope = 'partial' } of refunds)
      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status)
         values ($1, $2, $3, $4, 'manual', $5)`,
        [`r${nextId++}`, id, amount, scope, status],
      );
  };

  const list = (query: Partial<LeaderboardQueryDto>) =>
    service.list({ board: 'spending', scope: 'store', ...query });

  const ranks = async (query: Partial<LeaderboardQueryDto>) =>
    (await list({ organizationSlug: 'a', ...query })).data.map(
      ({ rank, value }) => [rank, value],
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('a', 'A', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('b', 'B', 'b', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    for (const id of ['amy', 'bob', 'cara', 'dan', 'eve', 'fay'])
      await client.query(
        `insert into "user" (id, name, email, first_name, banned, ban_expires) values ($1, $1, $2, $1, $3, $4)`,
        [
          id,
          `${id}@example.com`,
          id === 'eve' || id === 'fay',
          id === 'fay' ? '2026-12-01T00:00:00Z' : null,
        ],
      );

    await addOrder('amy', 150, '2026-12-01T02:00:00Z', {
      refunds: [{ amount: 10, status: 'pending' }],
    });
    await addOrder('amy', 200, '2026-12-01T05:00:00Z', {
      refunds: [{ amount: 50, status: 'refunded' }],
    });
    await addOrder('amy', 0, '2026-12-03T02:00:00Z');
    await addOrder('amy', 120, '2026-12-05T02:00:00Z', {
      orderStatus: 'OrderReturned',
      refunds: [{ amount: 120, status: 'settled' }],
    });
    await addOrder('amy', 80, '2026-12-07T02:00:00Z', {
      refunds: [{ amount: 80, status: 'settling', scope: 'full' }],
    });
    await addOrder('amy', 500, '2026-11-30T15:30:00Z');
    await addOrder('amy', 999, '2026-12-06T02:00:00Z', {
      orderStatus: 'OrderPaymentDue',
    });
    await addOrder('bob', 300, '2026-12-02T02:00:00Z');
    await addOrder('cara', 140, '2026-12-02T02:00:00Z');
    await addOrder('cara', 140, '2026-12-04T02:00:00Z');
    await addOrder('dan', 1000, '2026-12-02T02:00:00Z', { sellerId: 'b' });
    await addOrder('eve', 5000, '2026-12-02T02:00:00Z');
    await addOrder('fay', 50, '2026-12-02T02:00:00Z');
    await addOrder(null, 9999, '2026-12-02T02:00:00Z');
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    db = drizzle(client, { schema });
    service = new LeaderboardsService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('金額為有效消費扣掉已確認退款，同分同名次 1、1、3，停權到期的會員照列', async () => {
    await expect(ranks({})).resolves.toEqual([
      [1, 300],
      [1, 300],
      [3, 280],
      [4, 50],
    ]);
  });

  it('來店天數算不同的台北曆日，0 元兌換也算一天、全額退款不算', async () => {
    const { data } = await list({ board: 'visits', organizationSlug: 'a' });
    expect(data.map(({ rank, value }) => [rank, value])).toEqual([
      [1, 2],
      [1, 2],
      [3, 1],
      [3, 1],
    ]);
  });

  it('品牌榜跨門市，排除停權會員與訪客訂單', async () => {
    await expect(list({ scope: 'brand' })).resolves.toMatchObject({
      period: '2026-12',
      board: 'spending',
      scope: 'brand',
      total: 5,
      data: [
        { rank: 1, value: 1000 },
        { rank: 2, value: 300 },
        { rank: 2, value: 300 },
        { rank: 4, value: 280 },
        { rank: 5, value: 50 },
      ],
    });
  });

  it('品牌消費榜只加台幣門市，其他幣別的門市有自己的榜', async () => {
    await client.exec(
      `insert into organization (id, name, slug, currency, created_at, address_country, address_locality, address_region, street_address)
       values ('jp', 'JP', 'jp', 'JPY', now(), 'JP', '東京都', '千代田区', '丸の内')`,
    );
    const inJapan = { period: '2026-10' };
    await addOrder('amy', 3000, '2026-10-02T02:00:00Z', { sellerId: 'jp' });
    await addOrder('bob', 9000, '2026-10-02T02:00:00Z', { sellerId: 'jp' });
    await addOrder('amy', 100, '2026-10-03T02:00:00Z');

    try {
      await expect(list({ scope: 'brand', ...inJapan })).resolves.toMatchObject(
        {
          currency: 'TWD',
          total: 1,
          data: [{ rank: 1, value: 100 }],
        },
      );
      await expect(
        list({ organizationSlug: 'jp', ...inJapan }),
      ).resolves.toMatchObject({
        currency: 'JPY',
        data: [
          { rank: 1, value: 9000 },
          { rank: 2, value: 3000 },
        ],
      });
      await expect(
        list({ board: 'visits', scope: 'brand', ...inJapan }),
      ).resolves.toMatchObject({ currency: null, total: 2 });
      await expect(
        service.customerRanking(null, '2026-10'),
      ).resolves.toMatchObject([{ userId: 'amy', spending: 100 }]);
    } finally {
      await client.exec(
        `delete from "order" where payment_date between '2026-10-01' and '2026-10-31';
         delete from organization where id = 'jp'`,
      );
    }
  });

  it('歷來榜包含前幾個月，月榜只算該台北月份', async () => {
    await expect(ranks({ period: 'all' })).resolves.toEqual([
      [1, 800],
      [2, 300],
      [3, 280],
      [4, 50],
    ]);
    await expect(ranks({ period: '2026-11' })).resolves.toEqual([[1, 500]]);
  });

  it('分頁回傳 total 與該頁，所有列都是匿名、不帶會員 id 或 email', async () => {
    const result = await list({ organizationSlug: 'a', limit: 2, offset: 1 });

    expect(result.total).toBe(4);
    expect(result.data).toEqual([
      {
        rank: 1,
        value: 300,
        display: 'anonymous',
        name: null,
        imageUrl: null,
        serial: null,
      },
      {
        rank: 3,
        value: 280,
        display: 'anonymous',
        name: null,
        imageUrl: null,
        serial: null,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/amy|bob|cara|fay|example/);
  });

  it('不公開會員自填的外部頭像網址', async () => {
    await client.query(
      `update "user" set leaderboard_display = 'name', name_moderation_status = 'passed', image = 'https://tracker.example.com/a.png' where id = 'amy'`,
    );
    try {
      const { data } = await list({ organizationSlug: 'a' });

      expect(data[1]).toMatchObject({ display: 'name', imageUrl: null });
    } finally {
      await client.query(
        `update "user" set leaderboard_display = 'anonymous', name_moderation_status = 'pending', image = null where id = 'amy'`,
      );
    }
  });

  it('審核通過才公開名稱或暱稱，改回匿名不等排名快取就生效', async () => {
    await client.exec(
      `update "user" set leaderboard_display = 'name', name_moderation_status = 'passed', image = 'https://lh3.googleusercontent.com/a/amy' where id = 'amy';
       update "user" set leaderboard_display = 'nickname', leaderboard_nickname = '咖啡貓', leaderboard_nickname_moderation_status = 'passed', image = 'https://example.com/bob.png' where id = 'bob';
       update "user" set leaderboard_display = 'name', image = 'https://example.com/cara.png' where id = 'cara';
       update "user" set leaderboard_display = 'nickname', leaderboard_nickname = '拿鐵貓', leaderboard_nickname_member_avatar = true, leaderboard_nickname_moderation_status = 'passed', image = 'data:image/png;base64,AAAA' where id = 'fay';`,
    );
    try {
      const identities = async () =>
        (await list({ organizationSlug: 'a' })).data.map(
          ({ display, name, imageUrl }) => ({ display, name, imageUrl }),
        );

      await expect(identities()).resolves.toEqual([
        { display: 'nickname', name: '咖啡貓', imageUrl: null },
        {
          display: 'name',
          name: 'a*y',
          imageUrl: 'https://lh3.googleusercontent.com/a/amy',
        },
        { display: 'anonymous', name: null, imageUrl: null },
        { display: 'nickname', name: '拿鐵貓', imageUrl: null },
      ]);

      await client.query(
        `update "user" set leaderboard_display = 'anonymous' where id = 'amy'`,
      );
      await expect(identities()).resolves.toMatchObject([
        { display: 'nickname' },
        { display: 'anonymous', name: null, imageUrl: null },
        { display: 'anonymous' },
        { display: 'nickname' },
      ]);
    } finally {
      await client.exec(
        `update "user" set leaderboard_display = 'anonymous', leaderboard_nickname = null, leaderboard_nickname_member_avatar = false, leaderboard_nickname_moderation_status = 'pending', name_moderation_status = 'pending', image = null;`,
      );
    }
  });

  it('只公開該範圍的顧客序號，匿名或審核未過的不公開', async () => {
    await client.exec(
      `insert into customer_serial (id, organization_id, serial, user_id, issued_at) values
         ('brand-amy', null, 7, 'amy', now()),
         ('store-amy', 'a', 3, 'amy', now()),
         ('store-bob', 'a', 4, 'bob', now()),
         ('store-cara', 'a', 5, 'cara', now());
       update "user" set leaderboard_display = 'name', name_moderation_status = 'passed' where id in ('amy', 'fay');
       update "user" set leaderboard_display = 'name' where id = 'cara';`,
    );
    try {
      const serials = async (query: Partial<LeaderboardQueryDto>) =>
        (await list(query)).data.map(({ serial }) => serial);

      await expect(serials({ organizationSlug: 'a' })).resolves.toEqual([
        null,
        3,
        null,
        null,
      ]);
      await expect(serials({ scope: 'brand' })).resolves.toEqual([
        null,
        null,
        7,
        null,
        null,
      ]);
      await expect(
        service.customerRanking('a', '2026-12'),
      ).resolves.toMatchObject([
        { userId: 'amy', serial: 3 },
        { userId: 'bob', serial: 4 },
        { userId: 'cara', serial: 5 },
        { userId: 'fay', serial: null },
      ]);
    } finally {
      await client.exec(
        `delete from customer_serial;
         update "user" set leaderboard_display = 'anonymous', name_moderation_status = 'pending';`,
      );
    }
  });

  it('里程碑得主依身分設定顯示，收回的不列，停權或刪除帳號的顯示匿名', async () => {
    await client.exec(
      `insert into customer_milestone (id, organization_id, serial, user_id, order_id, reached_at, revoked_at) values
         ('brand', null, 1, 'amy', 'o0', '2026-12-01', null),
         ('ten', 'a', 10, null, 'o0', '2026-12-03', null),
         ('one', 'a', 1, 'amy', 'o0', '2026-12-01', null),
         ('hundred', 'a', 100, 'eve', 'o0', '2026-12-04', null),
         ('revoked', 'a', 10, 'bob', 'o0', '2026-12-02', now());
       update "user" set leaderboard_display = 'name', name_moderation_status = 'passed' where id in ('amy', 'bob', 'eve');`,
    );
    try {
      const anonymous = { display: 'anonymous', name: null, imageUrl: null };

      await expect(
        service.listMilestones({ scope: 'store', organizationSlug: 'a' }),
      ).resolves.toEqual([
        {
          display: 'name',
          imageUrl: null,
          name: 'a*y',
          reachedAt: expect.any(Date) as Date,
          serial: 1,
        },
        { ...anonymous, reachedAt: expect.any(Date) as Date, serial: 10 },
        { ...anonymous, reachedAt: expect.any(Date) as Date, serial: 100 },
      ]);
      await expect(
        service.listMilestones({ scope: 'brand' }),
      ).resolves.toMatchObject([{ name: 'a*y', serial: 1 }]);
    } finally {
      await client.exec(
        `delete from customer_milestone;
         update "user" set leaderboard_display = 'anonymous', name_moderation_status = 'pending';`,
      );
    }
  });

  it('找不到門市回 404', async () => {
    await expect(list({ organizationSlug: 'missing' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('我的名次涵蓋每個榜，沒上榜為 null', async () => {
    await expect(
      service.listMine('cara', { scope: 'store', organizationSlug: 'a' }),
    ).resolves.toEqual([
      { board: 'spending', currency: 'TWD', rank: 3, value: 280, total: 4 },
      { board: 'visits', currency: null, rank: 1, value: 2, total: 4 },
      { board: 'game', currency: null, rank: null, value: 0, total: 0 },
    ]);
    await expect(
      service.listMine('dan', { scope: 'store', organizationSlug: 'a' }),
    ).resolves.toEqual([
      { board: 'spending', currency: 'TWD', rank: null, value: 0, total: 4 },
      { board: 'visits', currency: null, rank: null, value: 0, total: 4 },
      { board: 'game', currency: null, rank: null, value: 0, total: 0 },
    ]);
  });

  it('顧客排行一次列出姓名、email、金額、天數與兩個名次，名次與公開榜一致', async () => {
    const row = (
      userId: string,
      spending: number,
      spendingRank: number,
      visits: number,
      visitsRank: number,
    ) => ({
      userId,
      name: userId,
      email: `${userId}@example.com`,
      spending,
      spendingRank,
      visits,
      visitsRank,
      serial: null,
    });

    await expect(service.customerRanking('a', '2026-12')).resolves.toEqual([
      row('amy', 300, 1, 2, 1),
      row('bob', 300, 1, 1, 3),
      row('cara', 280, 3, 2, 1),
      row('fay', 50, 4, 1, 3),
    ]);
    await expect(service.customerRanking(null, '2026-12')).resolves.toEqual([
      row('dan', 1000, 1, 1, 3),
      row('amy', 300, 2, 2, 1),
      row('bob', 300, 2, 1, 3),
      row('cara', 280, 4, 2, 1),
      row('fay', 50, 5, 1, 3),
    ]);
    await expect(service.customerRanking('a', 'all')).resolves.toMatchObject([
      { userId: 'amy', spending: 800, visits: 3 },
      { userId: 'bob' },
      { userId: 'cara' },
      { userId: 'fay' },
    ]);
    await expect(service.customerRanking('a', '2027-01')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('買預購券只算消費金額，到店兌換那天才算來店', async () => {
    const period = '2026-09';
    await client.exec(
      `insert into catalog_section (id, name) values ('coffee', '{"zh-TW":"咖啡"}');
       insert into catalog_item (id, catalog_section_id, name) values ('latte', 'coffee', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, gift_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 1, 100);`,
    );
    for (const userId of ['amy', 'bob'])
      await addOrder(userId, 500, '2026-09-01T02:00:00Z', {
        prepaidPlanId: 'plan',
      });
    await addOrder('amy', 0, '2026-09-03T02:00:00Z');

    try {
      await expect(ranks({ period })).resolves.toEqual([
        [1, 500],
        [1, 500],
      ]);
      await expect(ranks({ board: 'visits', period })).resolves.toEqual([
        [1, 1],
      ]);
      await expect(
        service.listMine('bob', {
          scope: 'store',
          organizationSlug: 'a',
          period,
        }),
      ).resolves.toEqual([
        { board: 'spending', currency: 'TWD', rank: 1, value: 500, total: 2 },
        { board: 'visits', currency: null, rank: null, value: 0, total: 1 },
        { board: 'game', currency: null, rank: null, value: 0, total: 0 },
      ]);
      await expect(service.customerRanking('a', period)).resolves.toMatchObject(
        [
          { userId: 'amy', spending: 500, visits: 1, visitsRank: 1 },
          { userId: 'bob', spending: 500, visits: 0, visitsRank: 2 },
        ],
      );
    } finally {
      await client.exec(
        `delete from "order" where payment_date < '2026-10-01'`,
      );
    }
  });

  it('排名快取 60 秒', async () => {
    await list({ organizationSlug: 'b' });
    await addOrder('amy', 2000, '2026-12-10T02:00:00Z', { sellerId: 'b' });

    expect((await list({ organizationSlug: 'b' })).total).toBe(1);
    vi.setSystemTime(NOW.getTime() + 60_000);
    expect((await list({ organizationSlug: 'b' })).total).toBe(2);
  });

  it('拒絕晚於台北時間當月的月份', async () => {
    await expect(list({ scope: 'brand', period: '2027-01' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.listMine('amy', { scope: 'brand', period: '2027-01' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('同一個 key 同時錯過快取只查一次，查詢失敗不留在快取', async () => {
    const select = vi.spyOn(db, 'select');

    const [first, second] = await Promise.all([
      list({ scope: 'brand' }),
      list({ scope: 'brand' }),
    ]);
    expect(second).toEqual(first);
    expect(
      select.mock.calls.filter(([fields]) => fields && 'rank' in fields),
    ).toHaveLength(1);

    select.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    await expect(list({ scope: 'brand', period: 'all' })).rejects.toThrow(
      'boom',
    );
    await expect(
      list({ scope: 'brand', period: 'all' }),
    ).resolves.toMatchObject({ total: 5 });
  });
});
