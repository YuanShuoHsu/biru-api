import { rmSync } from 'node:fs';

import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

const MIGRATION = '0381_catalog_contract';

const STORE = `
  insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
    ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
  insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');`;

describe(`${MIGRATION}：刪除舊菜單欄位與舊表`, () => {
  const open = async (data: string) => {
    const client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    const folder = migrationsBefore(MIGRATION);
    await migrate(db, { migrationsFolder: folder });
    rmSync(folder, { recursive: true, force: true });
    await client.exec(`${STORE}${data}`);

    return {
      client,
      apply: () => migrate(db, { migrationsFolder: './drizzle' }),
      rows: async (query: string) => (await client.query(query)).rows,
    };
  };

  it('保留上架列、最早的 offer、覆寫列與食譜，清掉沒連到目錄的選項與舊表的刪除紀錄', async () => {
    const { client, apply, rows } = await open(`
      insert into catalog_section (id, name) values ('drinks', '{"zh-TW":"飲品"}');
      insert into catalog_item (id, catalog_section_id, name, suggested_price) values
        ('latte', 'drinks', '{"zh-TW":"拿鐵"}', 120),
        ('tea', 'drinks', '{"zh-TW":"紅茶"}', 80);
      insert into catalog_modifier_group (id, display_name) values ('milk', '{"zh-TW":"換奶"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('oat', 'milk', '{"zh-TW":"燕麥奶"}');
      insert into menu_section (id, menu_id, name, catalog_section_id, hidden) values
        ('store-drinks', 'menu', '{"zh-TW":"飲品"}', 'drinks', true);
      insert into menu_item (id, menu_id, name, catalog_item_id, available_modes) values
        ('store-latte', 'menu', '{"zh-TW":"拿鐵"}', 'latte', '{pickup}'),
        ('store-tea', 'menu', null, 'tea', '{dineIn}');
      insert into offer (id, menu_item_id, menu_section_id, price, created_at) values
        ('first', 'store-latte', null, 110, '2026-01-01'),
        ('same-time', 'store-tea', null, 70, '2026-01-01'),
        ('later', 'store-latte', null, 130, '2026-02-01'),
        ('tied-later-id', 'store-tea', null, 75, '2026-01-01'),
        ('section-only', null, 'store-drinks', 50, '2026-01-01');
      insert into modifier_group (id, menu_id, display_name) values
        ('store-milk', 'menu', '{"zh-TW":"換奶"}'),
        ('removed', 'menu', '{"zh-TW":"刪掉的群組"}');
      insert into menu_item_modifier_group (id, menu_item_id, modifier_group_id) values ('link', 'store-latte', 'store-milk');
      insert into menu_item_add_on (id, menu_item_id, add_on_menu_item_id) values ('add-on', 'store-latte', 'store-tea');
      insert into modifier (id, menu_id, modifier_group_id, display_name, catalog_modifier_id, price_adjustment) values
        ('store-oat', 'menu', 'store-milk', '{"zh-TW":"燕麥奶"}', 'oat', 15),
        ('unlinked', null, 'store-milk', '{"zh-TW":"沒搬的選項"}', null, 5);
      insert into recipe (id, organization_id, name, menu_item_id, modifier_id) values
        ('latte-recipe', 'org', '{"zh-TW":"拿鐵"}', 'store-latte', null),
        ('oat-recipe', 'org', '{"zh-TW":"燕麥奶"}', null, 'store-oat');
      delete from modifier_group where id = 'removed';
    `);

    await apply();

    expect(
      await rows(
        `select id, catalog_item_id, available_modes::text[] from menu_item order by id`,
      ),
    ).toEqual([
      {
        id: 'store-latte',
        catalog_item_id: 'latte',
        available_modes: ['pickup'],
      },
      { id: 'store-tea', catalog_item_id: 'tea', available_modes: ['dineIn'] },
    ]);
    expect(
      await rows(`select id, catalog_section_id, hidden from menu_section`),
    ).toEqual([
      { id: 'store-drinks', catalog_section_id: 'drinks', hidden: true },
    ]);
    expect(
      await rows(`select id, menu_item_id, price from offer order by id`),
    ).toEqual([
      { id: 'first', menu_item_id: 'store-latte', price: '110.00' },
      { id: 'same-time', menu_item_id: 'store-tea', price: '70.00' },
    ]);
    expect(
      await rows(
        `select id, menu_id, catalog_modifier_id, price_adjustment from modifier`,
      ),
    ).toEqual([
      {
        id: 'store-oat',
        menu_id: 'menu',
        catalog_modifier_id: 'oat',
        price_adjustment: '15.00',
      },
    ]);
    expect(
      await rows(
        `select id, menu_item_id, modifier_id from recipe order by id`,
      ),
    ).toEqual([
      { id: 'latte-recipe', menu_item_id: 'store-latte', modifier_id: null },
      { id: 'oat-recipe', menu_item_id: null, modifier_id: 'store-oat' },
    ]);
    expect(
      await rows(
        `select table_name from information_schema.tables where table_name in ('menu_item_add_on', 'modifier_group', 'menu_item_modifier_group')`,
      ),
    ).toEqual([]);
    expect(
      await rows(
        `select table_name, record_id from deleted_record order by record_id`,
      ),
    ).toEqual(
      ['later', 'section-only', 'tied-later-id', 'unlinked'].map(
        (record_id) => ({
          table_name: record_id === 'unlinked' ? 'modifier' : 'offer',
          record_id,
        }),
      ),
    );
    await client.close();
  }, 60_000);

  it('還有沒連到目錄的品項時整個 migration 不生效', async () => {
    const { client, apply, rows } = await open(`
      insert into menu_item (id, menu_id, name) values ('restored', 'menu', '{"zh-TW":"從刪除紀錄還原"}');
      insert into offer (id, menu_item_id, price) values ('restored-offer', 'restored', 100);
    `);

    await expect(apply()).rejects.toMatchObject({
      cause: { message: expect.stringContaining('catalog_item_id') as unknown },
    });
    expect(await rows(`select id, name from menu_item`)).toEqual([
      { id: 'restored', name: { 'zh-TW': '從刪除紀錄還原' } },
    ]);
    await client.close();
  }, 60_000);
});
