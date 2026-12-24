import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

const MIGRATION = '0378_coupon_catalog_items';

describe(`${MIGRATION}：優惠券的指定品項換成目錄品項 id`, () => {
  let client: PGlite;
  let before: string;

  beforeAll(async () => {
    before = migrationsBefore(MIGRATION);
    client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values
        ('menu', 'org', '{"zh-TW":"菜單"}'),
        ('other-menu', 'other', '{"zh-TW":"菜單"}');
      insert into catalog_section (id, name) values ('drinks', '{"zh-TW":"飲品"}');
      insert into catalog_item (id, catalog_section_id, name) values
        ('latte', 'drinks', '{"zh-TW":"拿鐵"}'),
        ('tea', 'drinks', '{"zh-TW":"紅茶"}');
      insert into menu_item (id, menu_id, catalog_item_id) values
        ('latte', 'menu', 'latte'),
        ('tea-listing', 'menu', 'tea'),
        ('latte-listing', 'other-menu', 'latte');
      insert into coupon (id, code, discount_type, discount_value, scope, menu_item_ids, menu_section_ids, updated_at) values
        ('moved', 'MOVED', 'fixed', 10, 'item', array['latte'], null, '2026-12-01'),
        ('listed', 'LISTED', 'fixed', 10, 'item', array['tea-listing', 'gone', 'latte-listing', 'latte'], null, '2026-12-01'),
        ('section', 'SECTION', 'fixed', 10, 'item', null, array['drinks'], '2026-12-01'),
        ('order', 'ORDER', 'fixed', 10, 'order', null, null, '2026-12-01');
    `);

    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  it('上架列 id 換成目錄品項 id 並去掉重複，順序不變，對不到的保留', async () => {
    const { rows } = await client.query(
      'select id, menu_item_ids as "itemIds" from coupon order by id',
    );

    expect(rows).toEqual([
      { id: 'listed', itemIds: ['tea', 'gone', 'latte'] },
      { id: 'moved', itemIds: ['latte'] },
      { id: 'order', itemIds: null },
      { id: 'section', itemIds: null },
    ]);
  });
});
