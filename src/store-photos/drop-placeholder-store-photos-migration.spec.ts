import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

const MIGRATION = '0371_drop_placeholder_store_photos';

describe(`${MIGRATION}：清除示意照片`, () => {
  let client: PGlite;
  let before: string;

  const ids = async (query: string) =>
    (await client.query<{ id: string }>(query)).rows.map(({ id }) => id);

  beforeAll(async () => {
    before = migrationsBefore(MIGRATION);
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });

    await expect(ids('select id from store_photo')).resolves.toHaveLength(8);
    await client.exec(`
      insert into store_photo (id, image, alt) values
        ('uploaded', 'https://example.supabase.co/storage/v1/object/public/images/storePhoto/a.webp', '{"zh-TW":"吧台"}'),
        ('data-url', 'data:image/webp;base64,AAAA', '{"zh-TW":"門口"}');
      insert into deleted_record (batch_id, table_name, record_id, data, deleted_at) values
        (1, 'banner', 'expired', '{}', (now() at time zone 'UTC') - interval '31 days'),
        (2, 'banner', 'recent', '{}', (now() at time zone 'UTC') - interval '29 days');
    `);

    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  it('只刪 svg 示意照片，保留上傳的照片，也不留存到 deleted_record', async () => {
    await expect(
      ids('select id from store_photo order by id'),
    ).resolves.toEqual(['data-url', 'uploaded']);
    await expect(
      ids(
        `select record_id as id from deleted_record where table_name = 'store_photo'`,
      ),
    ).resolves.toEqual([]);
  });

  it('清除逾 30 天的刪除留存，保留期限內的', async () => {
    await expect(
      ids(
        `select record_id as id from deleted_record where table_name = 'banner'`,
      ),
    ).resolves.toEqual(['recent']);
  });

  it('之後的刪除照常留存', async () => {
    await client.exec(`delete from store_photo where id = 'uploaded'`);

    await expect(
      ids(
        `select record_id as id from deleted_record where table_name = 'store_photo'`,
      ),
    ).resolves.toEqual(['uploaded']);
  });
});
