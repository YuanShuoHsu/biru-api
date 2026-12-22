import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';

import { SET_NULL_REFERENCES } from './set-null-references.js';

describe('SET_NULL_REFERENCES', () => {
  let client: PGlite;

  beforeAll(async () => {
    client = createPGlite();
    await migrate(drizzle(client), { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it.each(Object.entries(SET_NULL_REFERENCES))(
    '涵蓋所有以 ON DELETE SET NULL 參照 %s 的欄位',
    async (parent, { column, organizationIdByTable }) => {
      const { rows } = await client.query(
        `select c.conrelid::regclass::text as "table", a.attname as "column"
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
         where c.contype = 'f' and c.confdeltype = 'n' and c.confrelid = $1::regclass
         order by 1`,
        [parent],
      );

      expect(rows).toEqual(
        Object.keys(organizationIdByTable)
          .toSorted()
          .map((table) => ({ table, column })),
      );
    },
  );
});
