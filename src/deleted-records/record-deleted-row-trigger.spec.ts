import type { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { banner } from '../db/schema/banners.js';
import { deletedRecord } from '../db/schema/deleted-records.js';
import * as schema from '../db/schema/index.js';
import { twoFactor, user } from '../db/schema/users.js';

describe('record_deleted_row trigger', () => {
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

  it('固定空的 search_path', async () => {
    const { rows } = await db.execute<{ config: string[] | null }>(sql`
      SELECT p.proconfig AS config
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'record_deleted_row'
    `);

    expect(rows).toEqual([{ config: ['search_path=""'] }]);
  });

  it('連線的 search_path 不含 public 時仍會留存刪除的列', async () => {
    await db.insert(banner).values({ id: 'b-search-path', image: 'x' });

    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL search_path = pg_catalog`);
      await tx.execute(
        sql`DELETE FROM public.banner WHERE id = 'b-search-path'`,
      );
    });

    const rows = await db
      .select({ tableName: deletedRecord.tableName })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, 'b-search-path'));
    expect(rows).toEqual([{ tableName: 'banner' }]);
  });

  it('帳號還在時刪掉的兩步驟驗證不留存，隨帳號一起刪除才留存', async () => {
    const copies = async () =>
      (
        await db
          .select({ tableName: deletedRecord.tableName })
          .from(deletedRecord)
          .where(eq(deletedRecord.recordId, 'tf'))
      ).map(({ tableName }) => tableName);
    const enable = () =>
      db.insert(twoFactor).values({
        id: 'tf',
        backupCodes: 'codes',
        secret: 'secret',
        userId: 'ann',
      });
    await db.insert(user).values({
      id: 'ann',
      email: 'ann@example.com',
      firstName: 'Ann',
      name: 'Ann',
    });

    await enable();
    await db.delete(twoFactor).where(eq(twoFactor.userId, 'ann'));
    expect(await copies()).toEqual([]);

    await enable();
    await db.delete(user).where(eq(user.id, 'ann'));
    expect(await copies()).toEqual(['two_factor']);
  });
});
