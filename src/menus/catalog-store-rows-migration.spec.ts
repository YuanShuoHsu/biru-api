import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrateStore } from '../../test/menu-catalog-migration.js';
import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

const MIGRATION = '0367_catalog_store_rows';

describe(`${MIGRATION}：放寬門市列的內容欄位`, () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let before: string;
  let after: string;

  const nullable = async () =>
    (
      await client.query<{ column: string; is_nullable: string }>(`
        select table_name || '.' || column_name as column, is_nullable
        from information_schema.columns
        where table_schema = 'public'
          and (table_name, column_name) in (
            ('menu_section', 'name'), ('menu_item', 'name'),
            ('modifier', 'modifier_group_id'), ('modifier', 'display_name'))
        order by 1`)
    ).rows;

  beforeAll(async () => {
    before = migrationsBefore(MIGRATION);
    after = migrationsBefore('0375_catalog_legacy_section_links');
    client = createEmptyPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into menu_section (id, menu_id, name) values ('drinks', 'menu', '{"zh-TW":"飲品"}');
      insert into menu_item (id, menu_id, menu_section_id, name) values
        ('latte', 'menu', 'drinks', '{"zh-TW":"拿鐵"}');
      insert into offer (id, menu_item_id, price) values ('latte-offer', 'latte', 120);
      insert into modifier_group (id, menu_id, display_name) values ('milk', 'menu', '{"zh-TW":"換奶"}');
      insert into modifier (id, modifier_group_id, display_name) values ('oat', 'milk', '{"zh-TW":"燕麥奶"}');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
    for (const folder of [before, after])
      rmSync(folder, { recursive: true, force: true });
  });

  it('舊菜單還沒搬到品牌目錄時拒絕執行並列出門市，欄位維持 not null', async () => {
    await expect(
      migrate(db, { migrationsFolder: after }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /not linked to the brand catalog.*: biru$/,
        ) as unknown,
      },
    });

    await expect(nullable()).resolves.toEqual([
      { column: 'menu_item.name', is_nullable: 'NO' },
      { column: 'menu_section.name', is_nullable: 'NO' },
      { column: 'modifier.display_name', is_nullable: 'NO' },
      { column: 'modifier.modifier_group_id', is_nullable: 'NO' },
    ]);
  });

  it('跑過搬移腳本後照常套用，既有資料不變', async () => {
    await migrateStore(db as unknown as DrizzleDB, 'menu', null, {
      apply: true,
      log: () => {},
    });

    await migrate(db, { migrationsFolder: after });

    await expect(nullable()).resolves.toEqual([
      { column: 'menu_item.name', is_nullable: 'YES' },
      { column: 'menu_section.name', is_nullable: 'YES' },
      { column: 'modifier.display_name', is_nullable: 'YES' },
      { column: 'modifier.modifier_group_id', is_nullable: 'YES' },
    ]);
    const { rows } = await client.query(`
      select i.name, i.menu_section_id, i.catalog_item_id, o.price
      from menu_item i join offer o on o.menu_item_id = i.id`);
    expect(rows).toEqual([
      {
        name: { 'zh-TW': '拿鐵' },
        menu_section_id: 'drinks',
        catalog_item_id: 'latte',
        price: '120.00',
      },
    ]);
  });
});
