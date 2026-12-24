import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

const MIGRATION = '0403_skip_two_factor_copies';

describe(`${MIGRATION}：清除停用兩步驟驗證留下的副本`, () => {
  let client: PGlite;
  let before: string;

  beforeAll(async () => {
    before = migrationsBefore(MIGRATION);
    client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });

    await client.exec(`
      insert into deleted_record (batch_id, table_name, record_id, data) values
        (1, 'two_factor', 'turned-off', '{"id":"turned-off","user_id":"ann"}'),
        (2, 'two_factor', 'with-account', '{"id":"with-account","user_id":"bob"}'),
        (2, 'user', 'bob', '{"id":"bob"}'),
        (3, 'two_factor', 'other-account', '{"id":"other-account","user_id":"cat"}'),
        (3, 'user', 'dan', '{"id":"dan"}');
    `);

    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  it('只留下和帳號同一批刪除的，還原帳號時才用得到', async () => {
    const { rows } = await client.query(
      `select record_id from deleted_record order by record_id`,
    );

    expect(rows).toEqual([
      { record_id: 'bob' },
      { record_id: 'dan' },
      { record_id: 'with-account' },
    ]);
  });
});
