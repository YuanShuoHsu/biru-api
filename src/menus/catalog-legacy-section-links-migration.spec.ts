import { readFileSync, rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrateStore } from '../../scripts/menu-catalog-migration.js';
import {
  migrationsBefore,
  migrationsWithout,
} from '../../test/migrations-before.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { MenuItemSalesService } from '../orders/menu-item-sales.service.js';

import { PublicMenusService } from './menus-public.service.js';

const MIGRATION = '0375_catalog_legacy_section_links';

const PROMO =
  '{"price":"120","validFrom":"2026-01-01","validThrough":"2099-12-31"}';
const OTHER_PROMO =
  '{"price":"70","validFrom":"2026-01-01","validThrough":"2099-12-31"}';

const openDb = () => {
  const client = createPGlite();

  return { client, db: drizzle(client, { schema }) };
};

describe(`${MIGRATION}：清空舊分類外鍵，跟隨品牌的售價清成 null`, () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let publicMenus: PublicMenusService;
  const folders: string[] = [];

  const migrateFrom = async (folder: string) => {
    folders.push(folder);
    await migrate(db, { migrationsFolder: folder });
  };

  const rows = async (query: string) => (await client.query(query)).rows;

  beforeAll(async () => {
    ({ client, db } = openDb());
    publicMenus = new PublicMenusService(
      db as unknown as DrizzleDB,
      {
        getSalesByMenuItemId: () => Promise.resolve(new Map()),
      } as unknown as MenuItemSalesService,
      {
        resetDailyLimits: () => Promise.resolve(0),
      } as unknown as MenuStockService,
    );

    // 舊菜單照 PR 2 以前的 schema 建，跑搬移腳本，再套用這個以外的 migration
    await migrateFrom(migrationsBefore('0367_catalog_store_rows'));
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values
        ('menu', 'org', '{"zh-TW":"菜單"}'),
        ('other-menu', 'other', '{"zh-TW":"菜單"}');
      insert into menu_section (id, menu_id, parent_section_id, name, sort_order) values
        ('drinks', 'menu', null, '{"zh-TW":"飲品"}', 0),
        ('coffee', 'menu', 'drinks', '{"zh-TW":"咖啡"}', 0),
        ('other-section', 'other-menu', null, '{"zh-TW":"別店"}', 0);
      insert into menu_item (id, menu_id, menu_section_id, name, sort_order, updated_at) values
        ('latte', 'menu', 'coffee', '{"zh-TW":"拿鐵"}', 0, '2026-12-01'),
        ('mocha', 'menu', 'coffee', '{"zh-TW":"摩卡"}', 1, '2026-12-01'),
        ('tea', 'menu', 'drinks', '{"zh-TW":"紅茶"}', 0, '2026-12-01'),
        ('cake', 'menu', 'drinks', '{"zh-TW":"蛋糕"}', 1, '2026-12-01'),
        ('other-cake', 'other-menu', 'other-section', '{"zh-TW":"別店蛋糕"}', 0, '2026-12-01');
      insert into offer (id, menu_item_id, menu_section_id, price, price_specification, updated_at) values
        ('latte-offer', 'latte', null, 120, null, '2026-12-01'),
        ('mocha-offer', 'mocha', 'coffee', 140, '${PROMO}', '2026-12-01'),
        ('tea-offer', 'tea', null, 80, null, '2026-12-01'),
        ('cake-offer', 'cake', null, 90, null, '2026-12-01'),
        ('other-cake-offer', 'other-cake', null, 60, null, '2026-12-01');
      insert into modifier_group (id, menu_id, display_name) values ('milk', 'menu', '{"zh-TW":"換奶"}');
      insert into menu_item_modifier_group (id, menu_item_id, modifier_group_id) values
        ('latte-milk', 'latte', 'milk');
      insert into modifier (id, modifier_group_id, display_name, price_adjustment, updated_at) values
        ('oat', 'milk', '{"zh-TW":"燕麥奶"}', 15, '2026-12-01'),
        ('soy', 'milk', '{"zh-TW":"豆漿"}', 10, '2026-12-01');
    `);
    await migrateStore(db as unknown as DrizzleDB, 'menu', null, {
      apply: true,
      log: () => {},
    });
    await migrateStore(db as unknown as DrizzleDB, 'other-menu', 'other', {
      apply: true,
      log: () => {},
    });
    await migrateFrom(migrationsWithout(MIGRATION));

    // 搬移之後門市自己改過的售價、加價與品牌之後改過的促銷，都要留著
    await client.exec(`
      update offer set price = 90 where id = 'tea-offer';
      update catalog_item set price_specification = '${OTHER_PROMO}' where id = 'cake';
      update modifier set price_adjustment = 12 where id = 'soy';
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
    for (const folder of folders)
      rmSync(folder, { recursive: true, force: true });
  });

  it('套用前後點餐菜單相同（offer 的舊 menuSectionId 之外），只有本店售價的來源改成跟隨品牌', async () => {
    const orderMenuOf = async (organizationId: string) => {
      const orderMenu = (await publicMenus.findOrderMenu(
        organizationId,
        'zh-TW',
      ))!;

      return {
        ...orderMenu,
        sections: orderMenu.sections.map((section) => ({
          ...section,
          menuItems: section.menuItems.map((item) => ({
            ...item,
            offers: item.offers.map((row) => ({ ...row, menuSectionId: null })),
          })),
        })),
      };
    };
    const before = await orderMenuOf('org');
    const otherBefore = await orderMenuOf('other');
    expect(
      before.sections
        .flatMap(({ menuItems }) => menuItems)
        .map(({ id, offers }) => [id, offers[0].price]),
    ).toEqual([
      ['latte', '120'],
      ['mocha', '140'],
      ['tea', '90'],
      ['cake', '90'],
    ]);

    await client.exec(readFileSync(`./drizzle/${MIGRATION}.sql`, 'utf8'));

    expect(await orderMenuOf('org')).toEqual(before);
    expect(await orderMenuOf('other')).toEqual(otherBefore);
  });

  it('舊分類外鍵全部清空，updated_at 不變', async () => {
    expect(
      await rows(`
        select 'menu_item' as t, count(*)::int as n from menu_item where menu_section_id is not null
        union all select 'offer', count(*)::int from offer where menu_section_id is not null
        union all select 'menu_section', count(*)::int from menu_section where parent_section_id is not null`),
    ).toEqual([
      { t: 'menu_item', n: 0 },
      { t: 'offer', n: 0 },
      { t: 'menu_section', n: 0 },
    ]);
    expect(
      await rows(
        `select distinct updated_at::text from menu_item union select distinct updated_at::text from offer`,
      ),
    ).toEqual([{ updated_at: '2026-12-01 00:00:00' }]);
  });

  it('只清掉品牌品項中與建議售價、品牌促銷相同的門市售價，以及與建議加價相同的選項加價', async () => {
    expect(
      await rows(
        `select id, price, price_specification from offer order by id`,
      ),
    ).toEqual([
      { id: 'cake-offer', price: '90.00', price_specification: null },
      { id: 'latte-offer', price: null, price_specification: null },
      { id: 'mocha-offer', price: null, price_specification: null },
      { id: 'other-cake-offer', price: '60.00', price_specification: null },
      { id: 'tea-offer', price: '90.00', price_specification: null },
    ]);
    expect(
      await rows(`select id, price_adjustment from modifier order by id`),
    ).toEqual([
      { id: 'oat', price_adjustment: null },
      { id: 'soy', price_adjustment: '12.00' },
    ]);
  });
});

describe(`${MIGRATION}：有沒連到目錄的舊菜單時拒絕`, () => {
  it('列出門市且不清任何外鍵', async () => {
    const { client, db } = openDb();
    const folder = migrationsBefore(MIGRATION);
    await migrate(db, { migrationsFolder: folder });
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into menu_section (id, menu_id, name) values ('drinks', 'menu', '{"zh-TW":"飲品"}');
      insert into menu_item (id, menu_id, menu_section_id, name) values
        ('restored', 'menu', 'drinks', '{"zh-TW":"從刪除紀錄還原"}');
    `);

    await expect(
      migrate(db, { migrationsFolder: './drizzle' }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /not linked to the brand catalog.*: biru$/,
        ) as unknown,
      },
    });
    expect(
      (await client.query(`select menu_section_id from menu_item`)).rows,
    ).toEqual([{ menu_section_id: 'drinks' }]);

    await client.close();
    rmSync(folder, { recursive: true, force: true });
  }, 60_000);
});
