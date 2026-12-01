import { readFileSync } from 'fs';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import {
  memberTierHistory,
  memberTierStatus,
} from '../db/schema/member-tiers.js';
import { pointTransaction } from '../db/schema/points.js';
import { toExpiresAt } from '../points/point-expiry.js';

const BACKFILL = readFileSync('./drizzle/0310_member_tiers.sql', 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) => statement.trim())
  .filter((statement) => statement.startsWith('INSERT INTO "member_tier'));

describe('0310 會員等級回填', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('依 12 個月內 earn 加 revoke 的點數寫入狀態與 qualified 歷程', async () => {
    for (const id of ['kitten', 'meowian', 'master', 'expired'])
      await client.query(
        `insert into "user" (id, name, email, first_name) values ($1, $1, $2, $1)`,
        [id, `${id}@example.com`],
      );
    const future = new Date(Date.now() + 30 * 86_400_000);
    const past = new Date(Date.now() - 86_400_000);
    let nextId = 0;
    const add = (
      userId: string,
      points: number,
      type: 'adjust' | 'earn' | 'redeem' | 'revoke',
      expiresAt: Date | null = future,
    ) => ({
      id: `t${nextId++}`,
      expiresAt,
      points,
      remainingPoints: 0,
      type,
      userId,
    });
    await db
      .insert(pointTransaction)
      .values([
        add('kitten', 59, 'earn'),
        add('kitten', 100, 'adjust'),
        add('meowian', 80, 'earn'),
        add('meowian', -20, 'revoke'),
        add('meowian', -50, 'redeem'),
        add('master', 150, 'earn'),
        add('expired', 200, 'earn', past),
        add('expired', 200, 'earn', null),
      ]);

    const before = Date.now();
    for (const statement of BACKFILL) await client.exec(statement);

    const statuses = await db.select().from(memberTierStatus);
    expect(
      statuses
        .map(({ tier, userId }) => ({ tier, userId }))
        .sort((a, b) => a.userId.localeCompare(b.userId)),
    ).toEqual([
      { tier: 'master', userId: 'master' },
      { tier: 'meowian', userId: 'meowian' },
    ]);
    for (const status of statuses) {
      expect(status.qualifiedAt.getTime()).toBeGreaterThanOrEqual(
        before - 1000,
      );
      expect(status.expiresAt).toEqual(toExpiresAt(status.qualifiedAt));
    }
    expect(
      (await db.select().from(memberTierHistory))
        .map(({ fromTier, reason, toTier, userId }) => ({
          fromTier,
          reason,
          toTier,
          userId,
        }))
        .sort((a, b) => a.userId.localeCompare(b.userId)),
    ).toEqual([
      {
        fromTier: 'kitten',
        reason: 'qualified',
        toTier: 'master',
        userId: 'master',
      },
      {
        fromTier: 'kitten',
        reason: 'qualified',
        toTier: 'meowian',
        userId: 'meowian',
      },
    ]);
  });

  it('台灣時間 2/29 回填的資格在隔年 2/28 結束', async () => {
    const expiresAtSql = BACKFILL[0]
      .split('\n')
      .find((line) => line.includes("interval '1 year'"))!
      .trim()
      .replace(/,$/, '')
      .replaceAll('now()', "'2028-02-29 10:00:00+08'::timestamptz");
    const [{ expires_at }] = (
      await client.query<{ expires_at: string }>(
        `select to_char(${expiresAtSql}, 'YYYY-MM-DD"T"HH24:MI:SS.MS') as expires_at`,
      )
    ).rows;

    expect(`${expires_at}Z`).toBe(
      toExpiresAt(new Date('2028-02-29T02:00:00Z')).toISOString(),
    );
  });
});
