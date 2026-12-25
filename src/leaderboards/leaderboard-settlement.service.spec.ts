import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { LeaderboardSettlementService } from './leaderboard-settlement.service.js';
import { LeaderboardsService } from './leaderboards.service.js';

const PERIOD = '2026-12';

describe('LeaderboardSettlementService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let settlements: LeaderboardSettlementService;
  let nextId = 0;

  const addOrder = async (
    userId: string,
    total: number,
    paymentDate: string,
    prepaidPlanId: string | null = null,
  ) => {
    const id = `o${nextId++}`;
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, user_id, prepaid_plan_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', 'OrderDelivered', 'Cash', 'a', $2, $3::timestamptz at time zone 'UTC', $4, $5)`,
      [id, total, paymentDate, userId, prepaidPlanId],
    );
    return id;
  };

  // 每次都用新的 service，不受 60 秒快取影響
  const leaderboards = () =>
    new LeaderboardsService(db, new FakeImageStorageService());

  const board = async (name: 'spending' | 'visits', period = PERIOD) => {
    const { data, total } = await leaderboards().list({
      board: name,
      scope: 'store',
      organizationSlug: 'a',
      period,
    });
    return { total, rows: data.map(({ rank, value }) => [rank, value]) };
  };

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('a', 'A', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name) values
         ('amy', 'amy', 'amy@example.com', 'amy'),
         ('bob', 'bob', 'bob@example.com', 'bob'),
         ('cara', 'cara', 'cara@example.com', 'cara');
       insert into catalog_section (id, name) values ('coffee', '{"zh-TW":"咖啡"}');
       insert into catalog_item (id, catalog_section_id, name) values ('latte', 'coffee', '{"zh-TW":"拿鐵"}');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100);`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-31T16:10:00Z'),
      toFake: ['Date'],
    });
    settlements = new LeaderboardSettlementService(db);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await client.exec(
      `delete from leaderboard_settlement; delete from refund; delete from "order"; update "user" set banned = false;`,
    );
  });

  it('結算台北時間的上個月，品牌與每家門市各三個榜，重跑不重複', async () => {
    await addOrder('amy', 300, '2026-12-31T15:59:00Z');
    await addOrder('bob', 100, '2026-12-31T16:01:00Z');

    await expect(settlements.settlePreviousMonth()).resolves.toBe(6);
    await expect(settlements.settlePreviousMonth()).resolves.toBe(0);
    const { rows } = await client.query(
      `select board, organization_id, period, user_id, rank, value from leaderboard_settlement
       join leaderboard_snapshot on settlement_id = leaderboard_settlement.id
       order by organization_id nulls first, board`,
    );
    expect(rows).toEqual(
      [null, 'a'].flatMap((organization_id) =>
        [
          { board: 'spending', value: '300.00' },
          { board: 'visits', value: '1.00' },
        ].map((row) => ({
          ...row,
          organization_id,
          period: PERIOD,
          rank: 1,
          user_id: 'amy',
        })),
      ),
    );
  });

  it('結算後的退款不改榜與顧客排行，沒結算過的月份照舊即時計算', async () => {
    const refunded = await addOrder('amy', 300, '2026-12-02T02:00:00Z');
    await addOrder('bob', 200, '2026-12-02T02:00:00Z');
    await addOrder('cara', 200, '2026-12-03T02:00:00Z', 'plan');
    const old = await addOrder('amy', 500, '2026-11-02T02:00:00Z');
    const live = await leaderboards().customerRanking('a', PERIOD);

    await settlements.settlePreviousMonth();
    for (const id of [refunded, old])
      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status)
         values ($1, $1, (select total from "order" where id = $1), 'full', 'manual', 'refunded')`,
        [id],
      );

    await expect(board('spending')).resolves.toEqual({
      total: 3,
      rows: [
        [1, 300],
        [2, 200],
        [2, 200],
      ],
    });
    await expect(board('visits')).resolves.toMatchObject({ total: 2 });
    await expect(board('spending', '2026-11')).resolves.toMatchObject({
      total: 0,
    });
    expect(live).toMatchObject([
      { userId: 'amy', visitsRank: 1 },
      { userId: 'bob', visitsRank: 1 },
      { userId: 'cara', visits: 0, visitsRank: 3 },
    ]);
    await expect(leaderboards().customerRanking('a', PERIOD)).resolves.toEqual(
      live,
    );
  });

  it('結算後停權的會員名次保留、改為匿名', async () => {
    await client.exec(
      `update "user" set leaderboard_display = 'name', name_moderation_status = 'passed' where id = 'amy'`,
    );
    await addOrder('amy', 300, '2026-12-02T02:00:00Z');
    await settlements.settlePreviousMonth();

    const first = async () =>
      (
        await leaderboards().list({
          board: 'spending',
          scope: 'brand',
          period: PERIOD,
        })
      ).data;
    await expect(first()).resolves.toMatchObject([
      { rank: 1, display: 'name', name: 'a*y' },
    ]);
    await client.exec(`update "user" set banned = true where id = 'amy'`);
    await expect(first()).resolves.toMatchObject([
      { rank: 1, value: 300, display: 'anonymous', name: null },
    ]);
  });

  it('結算後刪除帳號，名次保留、改為匿名，顧客排行不列', async () => {
    await client.exec(
      `insert into "user" (id, name, email, first_name) values ('dan', 'dan', 'dan@example.com', 'dan')`,
    );
    await addOrder('dan', 900, '2026-12-02T02:00:00Z');
    await addOrder('bob', 100, '2026-12-02T02:00:00Z');
    await settlements.settlePreviousMonth();
    await client.exec(`delete from "user" where id = 'dan'`);

    await expect(board('spending')).resolves.toEqual({
      total: 2,
      rows: [
        [1, 900],
        [2, 100],
      ],
    });
    await expect(
      leaderboards().customerRanking('a', PERIOD),
    ).resolves.toMatchObject([{ userId: 'bob', spendingRank: 2 }]);
  });
});
