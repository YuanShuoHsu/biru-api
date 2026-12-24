import { readFileSync, rmSync } from 'node:fs';

import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

const { entries } = JSON.parse(
  readFileSync('drizzle/meta/_journal.json', 'utf8'),
) as { entries: { tag: string }[] };
const { tag } = entries.find(({ tag }) => tag.endsWith('_reservations'))!;

it('依原本的內用桌數建立 1 到 N 號桌；不開放內用的門市沒有桌位', async () => {
  const client = createEmptyPGlite();
  const db = drizzle(client, { schema });
  const folder = migrationsBefore(tag);
  await migrate(db, { migrationsFolder: folder });
  rmSync(folder, { recursive: true, force: true });
  await client.exec(`
    insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, dine_in_table_count) values
      ('three', 'Three', 'three', now(), 'TW', '桃園市', '大園區', '中正東路一段', 3),
      ('none', 'None', 'none', now(), 'TW', '桃園市', '大園區', '中正東路一段', null);`);

  await migrate(db, { migrationsFolder: './drizzle' });

  const { rows } = await client.query(
    'select organization_id, table_number, min_party_size, max_party_size from dining_table order by table_number',
  );
  expect(rows).toEqual(
    [1, 2, 3].map((tableNumber) => ({
      max_party_size: 4,
      min_party_size: 1,
      organization_id: 'three',
      table_number: tableNumber,
    })),
  );
  await client.close();
}, 60_000);
