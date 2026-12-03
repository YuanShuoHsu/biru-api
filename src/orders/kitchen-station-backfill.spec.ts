import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';

import { createPGlite } from '../../test/pglite.js';

const backfill = readFileSync('./drizzle/0315_kitchen_stations.sql', 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) => statement.trim())
  .filter((statement) => /^(INSERT|UPDATE)\b/.test(statement));

const routes = (via: 'order_ticket_printer_id' | 'kitchen_station_id') => `
  WITH RECURSIVE chain AS (
    SELECT i.id AS menu_item_id, m.organization_id, i.menu_id, 0 AS depth,
           i.${via} AS target, i.menu_section_id AS section_id
    FROM menu_item i JOIN menu m ON m.id = i.menu_id
    UNION ALL
    SELECT c.menu_item_id, c.organization_id, c.menu_id, c.depth + 1,
           s.${via}, s.parent_section_id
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
    JOIN printer p ON p.${via === 'order_ticket_printer_id' ? 'id' : 'kitchen_station_id'} = c.target
      AND p.organization_id = c.organization_id AND p.purpose = 'orderTicket'
    WHERE c.menu_item_id = i.id
    ORDER BY c.depth, p.is_default DESC, p.created_at, p.id LIMIT 1
  ), f.id) AS printer_id
  FROM menu_item i
  JOIN menu m ON m.id = i.menu_id
  LEFT JOIN fallback f ON f.organization_id = m.organization_id`;

describe('既有工作單印表機搬成同名工作站，品項對應的印表機不變', () => {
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
        ('invoice-a', 'org-a', 'invoice', '櫃台', 'biru-invoice', 'ha1', false, '2026-01-01'),
        ('only-b', 'org-b', 'orderTicket', '吧台', 'biru-only-b', 'ha1', false, '2026-01-01');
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
        ('c-section', 'menu-c', null, '{"zh-TW":"飲品"}', null);
      insert into menu_item (id, menu_id, menu_section_id, name, order_ticket_printer_id) values
        ('latte', 'menu-a', 'coffee', '{"zh-TW":"拿鐵"}', null),
        ('affogato', 'menu-a', 'coffee', '{"zh-TW":"阿法奇朵"}', 'kitchen'),
        ('pasta', 'menu-a', 'food', '{"zh-TW":"紅醬麵"}', null),
        ('cookie', 'menu-a', 'misc', '{"zh-TW":"餅乾"}', null),
        ('b-tea', 'menu-b', 'b-section', '{"zh-TW":"紅茶"}', 'only-b'),
        ('c-tea', 'menu-c', 'c-section', '{"zh-TW":"紅茶"}', null);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('每台工作單印表機各有一個同名工作站，預設那台排最前面', async () => {
    const before = await client.query(
      `${routes('order_ticket_printer_id')} order by menu_item_id`,
    );

    for (const statement of backfill) await client.exec(statement);

    const { rows: stations } = await client.query(
      `select p.id as printer_id, s.organization_id, s.name, s.sort_order, s.is_expediter
       from printer p left join kitchen_station s on s.id = p.kitchen_station_id
       order by p.id`,
    );
    expect(stations).toEqual([
      {
        printer_id: 'bar',
        organization_id: 'org-a',
        name: '吧台',
        sort_order: 1,
        is_expediter: false,
      },
      {
        printer_id: 'invoice-a',
        organization_id: null,
        name: null,
        sort_order: null,
        is_expediter: null,
      },
      {
        printer_id: 'kitchen',
        organization_id: 'org-a',
        name: '廚房',
        sort_order: 0,
        is_expediter: false,
      },
      {
        printer_id: 'only-b',
        organization_id: 'org-b',
        name: '吧台',
        sort_order: 0,
        is_expediter: false,
      },
      {
        printer_id: 'unnamed',
        organization_id: 'org-a',
        name: 'biru-unnamed',
        sort_order: 2,
        is_expediter: false,
      },
    ]);

    const after = await client.query(
      `${routes('kitchen_station_id')} order by menu_item_id`,
    );
    expect(after.rows).toEqual(before.rows);
    expect(before.rows).toEqual([
      { menu_item_id: 'affogato', printer_id: 'kitchen' },
      { menu_item_id: 'b-tea', printer_id: 'only-b' },
      { menu_item_id: 'c-tea', printer_id: null },
      { menu_item_id: 'cookie', printer_id: 'unnamed' },
      { menu_item_id: 'latte', printer_id: 'bar' },
      { menu_item_id: 'pasta', printer_id: 'kitchen' },
    ]);
  });
});
