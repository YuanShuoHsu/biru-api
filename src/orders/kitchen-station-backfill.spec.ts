import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';

import { KITCHEN_STATION_ROUTING_MISMATCHES } from '../../test/kitchen-station-routing.js';
import { createPGlite } from '../../test/pglite.js';

const backfill = readFileSync('./drizzle/0315_kitchen_stations.sql', 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) => statement.trim())
  .filter((statement) => /^(INSERT|UPDATE)\b/.test(statement));

const legacyRoutes = `
  WITH RECURSIVE chain AS (
    SELECT i.id AS menu_item_id, m.organization_id, i.menu_id, 0 AS depth,
           i.order_ticket_printer_id AS target, i.menu_section_id AS section_id
    FROM menu_item i JOIN menu m ON m.id = i.menu_id
    UNION ALL
    SELECT c.menu_item_id, c.organization_id, c.menu_id, c.depth + 1,
           s.order_ticket_printer_id, s.parent_section_id
    FROM chain c JOIN menu_section s ON s.id = c.section_id AND s.menu_id = c.menu_id
    WHERE c.depth < 100
  ),
  fallback AS (
    SELECT DISTINCT ON (organization_id) organization_id, id
    FROM printer WHERE purpose = 'orderTicket'
    ORDER BY organization_id, is_default DESC, created_at, id
  )
  SELECT i.id AS menu_item_id, COALESCE((
    SELECT p.id FROM chain c
    JOIN printer p ON p.id = c.target
      AND p.organization_id = c.organization_id AND p.purpose = 'orderTicket'
    WHERE c.menu_item_id = i.id
    ORDER BY c.depth LIMIT 1
  ), f.id) AS printer_id
  FROM menu_item i
  JOIN menu m ON m.id = i.menu_id
  LEFT JOIN fallback f ON f.organization_id = m.organization_id
  ORDER BY i.id`;

describe('既有工作單印表機搬成同 id 的工作站，品項對應的印表機不變', () => {
  let client: PGlite;

  beforeAll(async () => {
    client = createPGlite();
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org-a', 'A', 'a', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('org-b', 'B', 'b', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('org-c', 'C', 'c', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into printer (id, organization_id, purpose, name, username, digest_ha1, is_default, created_at) values
        ('bar', 'org-a', 'orderTicket', '吧台', 'biru-bar', 'ha1', false, '2026-01-01'),
        ('kitchen', 'org-a', 'orderTicket', '廚房', 'biru-kitchen', 'ha1', true, '2026-01-02'),
        ('unnamed', 'org-a', 'orderTicket', null, 'biru-unnamed', 'ha1', false, '2026-01-03'),
        ('clash-name', 'org-a', 'orderTicket', 'biru-clash', 'biru-clash-name', 'ha1', false, '2026-01-04'),
        ('clash-name-2', 'org-a', 'orderTicket', 'biru-clash (2)', 'biru-clash-name-2', 'ha1', false, '2026-01-05'),
        ('clash', 'org-a', 'orderTicket', null, 'biru-clash', 'ha1', false, '2026-01-06'),
        ('invoice-a', 'org-a', 'invoice', '櫃台', 'biru-invoice', 'ha1', false, '2026-01-01'),
        ('only-b', 'org-b', 'orderTicket', 'biru-unnamed', 'biru-only-b', 'ha1', false, '2026-01-01');
      insert into menu (id, organization_id, name) values
        ('menu-a', 'org-a', '{"zh-TW":"菜單"}'),
        ('menu-b', 'org-b', '{"zh-TW":"菜單"}'),
        ('menu-c', 'org-c', '{"zh-TW":"菜單"}');
      insert into menu_section (id, menu_id, parent_section_id, name, order_ticket_printer_id) values
        ('drinks', 'menu-a', null, '{"zh-TW":"飲品"}', 'bar'),
        ('coffee', 'menu-a', 'drinks', '{"zh-TW":"咖啡"}', null),
        ('food', 'menu-a', null, '{"zh-TW":"餐點"}', null),
        ('misc', 'menu-a', null, '{"zh-TW":"其他"}', 'unnamed'),
        ('b-section', 'menu-b', null, '{"zh-TW":"飲品"}', null),
        ('b-cross', 'menu-b', null, '{"zh-TW":"錯店"}', 'kitchen'),
        ('c-section', 'menu-c', null, '{"zh-TW":"飲品"}', null);
      insert into menu_item (id, menu_id, menu_section_id, name, order_ticket_printer_id) values
        ('latte', 'menu-a', 'coffee', '{"zh-TW":"拿鐵"}', null),
        ('affogato', 'menu-a', 'coffee', '{"zh-TW":"阿法奇朵"}', 'kitchen'),
        ('pasta', 'menu-a', 'food', '{"zh-TW":"紅醬麵"}', null),
        ('cookie', 'menu-a', 'misc', '{"zh-TW":"餅乾"}', null),
        ('scone', 'menu-a', 'food', '{"zh-TW":"司康"}', 'clash'),
        ('b-tea', 'menu-b', 'b-section', '{"zh-TW":"紅茶"}', 'only-b'),
        ('b-wrong', 'menu-b', 'b-cross', '{"zh-TW":"錯店品項"}', 'bar'),
        ('c-tea', 'menu-c', 'c-section', '{"zh-TW":"紅茶"}', null);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('每台工作單印表機各有一個同 id 的工作站，名稱不撞，預設那台排最前面', async () => {
    const before = (await client.query(legacyRoutes)).rows;

    for (const statement of backfill) await client.exec(statement);

    const { rows: stations } = await client.query(
      `select p.id as printer_id, s.id as station_id, s.organization_id, s.name, s.sort_order, s.is_expediter
       from printer p left join kitchen_station s on s.id = p.kitchen_station_id
       order by p.organization_id, s.sort_order, p.id`,
    );
    const station = (
      id: string,
      organizationId: string,
      name: string,
      sortOrder: number,
    ) => ({
      printer_id: id,
      station_id: id,
      organization_id: organizationId,
      name,
      sort_order: sortOrder,
      is_expediter: false,
    });
    expect(stations).toEqual([
      station('kitchen', 'org-a', '廚房', 0),
      station('bar', 'org-a', '吧台', 1),
      station('unnamed', 'org-a', 'biru-unnamed', 2),
      station('clash-name', 'org-a', 'biru-clash', 3),
      station('clash-name-2', 'org-a', 'biru-clash (2)', 4),
      station('clash', 'org-a', 'biru-clash (3)', 5),
      {
        printer_id: 'invoice-a',
        station_id: null,
        organization_id: null,
        name: null,
        sort_order: null,
        is_expediter: null,
      },
      station('only-b', 'org-b', 'biru-unnamed', 0),
    ]);

    const { rows: mapped } = await client.query(
      `select id, kitchen_station_id from menu_section where kitchen_station_id is not null
       union all
       select id, kitchen_station_id from menu_item where kitchen_station_id is not null
       order by id`,
    );
    expect(mapped).toEqual([
      { id: 'affogato', kitchen_station_id: 'kitchen' },
      { id: 'b-tea', kitchen_station_id: 'only-b' },
      { id: 'drinks', kitchen_station_id: 'bar' },
      { id: 'misc', kitchen_station_id: 'unnamed' },
      { id: 'scone', kitchen_station_id: 'clash' },
    ]);

    expect((await client.query(legacyRoutes)).rows).toEqual(before);
    expect(before).toEqual([
      { menu_item_id: 'affogato', printer_id: 'kitchen' },
      { menu_item_id: 'b-tea', printer_id: 'only-b' },
      { menu_item_id: 'b-wrong', printer_id: 'only-b' },
      { menu_item_id: 'c-tea', printer_id: null },
      { menu_item_id: 'cookie', printer_id: 'unnamed' },
      { menu_item_id: 'latte', printer_id: 'bar' },
      { menu_item_id: 'pasta', printer_id: 'kitchen' },
      { menu_item_id: 'scone', printer_id: 'clash' },
    ]);
    await expect(
      client.query(KITCHEN_STATION_ROUTING_MISMATCHES),
    ).resolves.toMatchObject({ rows: [] });
  });
});
