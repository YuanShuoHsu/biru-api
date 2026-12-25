import { PGlite } from '@electric-sql/pglite';
import { BadRequestException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { LeaderboardQueryDto } from '../leaderboards/dto/leaderboard-query.dto.js';
import { LeaderboardSettlementService } from '../leaderboards/leaderboard-settlement.service.js';
import { LeaderboardsService } from '../leaderboards/leaderboards.service.js';
import { TasksService } from '../tasks/tasks.service.js';

import { GameRunsService } from './game-runs.service.js';

const NOW = new Date('2026-12-31T15:00:00Z');

describe('GameRunsService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let leaderboards: LeaderboardsService;
  let service: GameRunsService;
  let nextId = 0;

  const addOrder = (
    userId: string,
    sellerId: string,
    orderStatus = 'OrderDelivered',
    paymentDate = '2026-10-01T02:00:00Z',
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, payment_date, user_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', $3, 100, $4::timestamptz at time zone 'UTC', $5)`,
      [`o${nextId++}`, orderStatus, sellerId, paymentDate, userId],
    );

  const passSeconds = (seconds: number) =>
    vi.setSystemTime(Date.now() + seconds * 1000);

  const play = async (userId: string, score: number) => {
    const { id } = await service.start(userId);
    passSeconds(score / 10);
    await service.submit(id, userId, score);
  };

  const ranks = async (query: Partial<LeaderboardQueryDto> = {}) =>
    (
      await leaderboards.list({ board: 'game', scope: 'brand', ...query })
    ).data.map(({ rank, value }) => [rank, value]);

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('a', 'A', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('b', 'B', 'b', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name) values
         ('amy', 'amy', 'amy@example.com', 'amy'),
         ('bob', 'bob', 'bob@example.com', 'bob'),
         ('cara', 'cara', 'cara@example.com', 'cara');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    leaderboards = new LeaderboardsService(db, new FakeImageStorageService());
    service = new GameRunsService(db, leaderboards);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await client.exec(
      `delete from leaderboard_settlement; delete from game_run; delete from "order"; delete from deleted_record; update "user" set banned = false;`,
    );
  });

  it('每位會員取最高分，同分同名次，送出後不等排名快取就上榜', async () => {
    await expect(ranks()).resolves.toEqual([]);

    await play('amy', 300);
    await play('amy', 120);
    await play('bob', 300);
    await play('cara', 200);

    await expect(ranks()).resolves.toEqual([
      [1, 300],
      [1, 300],
      [3, 200],
    ]);
    await expect(
      leaderboards.listMine('cara', { scope: 'brand' }),
    ).resolves.toContainEqual({ board: 'game', rank: 3, value: 200, total: 3 });

    await client.exec(`update "user" set banned = true where id = 'bob'`);
    leaderboards.forget('game');
    await expect(ranks()).resolves.toEqual([
      [1, 300],
      [2, 200],
    ]);
  });

  it('一局只能送一次，也不能送別人的', async () => {
    const { id } = await service.start('amy');
    passSeconds(10);

    await expect(service.submit(id, 'bob', 50)).rejects.toThrow(
      BadRequestException,
    );
    await service.submit(id, 'amy', 50);
    await expect(service.submit(id, 'amy', 60)).rejects.toThrow(
      BadRequestException,
    );
    await expect(ranks()).resolves.toEqual([[1, 50]]);
  });

  it('擋下比經過時間高的分數，留 5 秒給網路延遲', async () => {
    const { id } = await service.start('amy');
    passSeconds(10);

    await expect(service.submit(id, 'amy', 151)).rejects.toThrow(
      BadRequestException,
    );
    await service.submit(id, 'amy', 150);
  });

  it('開局滿 1 小時就作廢', async () => {
    const { id } = await service.start('amy');
    passSeconds(60 * 60);

    await expect(service.submit(id, 'amy', 100)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('門市榜只列在那裡有過有效消費的會員，不限當月', async () => {
    await play('amy', 100);
    await play('bob', 200);
    await play('cara', 300);
    await addOrder('amy', 'a');
    await addOrder('amy', 'b');
    await addOrder('bob', 'b');
    await addOrder('cara', 'a', 'OrderPaymentDue');

    await expect(
      ranks({ scope: 'store', organizationSlug: 'a' }),
    ).resolves.toEqual([[1, 100]]);
    await expect(
      ranks({ scope: 'store', organizationSlug: 'b' }),
    ).resolves.toEqual([
      [1, 200],
      [2, 100],
    ]);
  });

  it('月榜依送出時間歸月，結算後讀快照，不發獎勵', async () => {
    await play('amy', 100);
    vi.setSystemTime(new Date('2026-12-31T15:59:55Z'));
    await play('amy', 200);
    leaderboards.forget('game');

    await expect(ranks({ period: '2026-12' })).resolves.toEqual([[1, 100]]);
    await expect(ranks({ period: '2027-01' })).resolves.toEqual([[1, 200]]);
    await expect(ranks({ period: 'all' })).resolves.toEqual([[1, 200]]);

    await new LeaderboardSettlementService(db).settlePreviousMonth();
    await client.exec('delete from game_run');
    leaderboards.forget('game');
    await expect(ranks({ period: '2026-12' })).resolves.toEqual([[1, 100]]);
    const { rows } = await client.query('select 1 from customer_reward_grant');
    expect(rows).toEqual([]);
  });

  it('清除過期沒送出的局，不留存到刪除紀錄', async () => {
    await play('amy', 100);
    await service.start('amy');
    await client.exec(
      `update game_run set created_at = created_at - interval '1 day'`,
    );
    const { id } = await service.start('amy');
    await client.query('update game_run set created_at = $1 where id = $2', [
      new Date().toISOString(),
      id,
    ]);
    const tasks = new (
      TasksService as unknown as new (db: DrizzleDB) => TasksService
    )(db);

    await tasks.handleGameRunRetentionCron();

    const { rows } = await client.query(
      'select score from game_run order by score',
    );
    expect(rows).toEqual([{ score: 100 }, { score: null }]);
    await expect(client.query('select 1 from deleted_record')).resolves.toEqual(
      expect.objectContaining({ rows: [] }),
    );
  });
});
