import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { KITCHEN_STATION_ROUTING_MISMATCHES } from '../../test/kitchen-station-routing.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import type { CreateMenuItemDto } from './dto/create-menu-item.dto.js';
import type { CreateMenuSectionDto } from './dto/create-menu-section.dto.js';
import { MenusService } from './menus.service.js';

describe('MenusService 寫入工作單印表機時一併寫入它的工作站', () => {
  let client: PGlite;
  let service: MenusService;

  const stationsOf = async (table: 'menu_item' | 'menu_section', id: string) =>
    (
      await client.query(
        `select order_ticket_printer_id, kitchen_station_id from ${table} where id = $1`,
        [id],
      )
    ).rows[0];

  const mismatches = async () =>
    (await client.query(KITCHEN_STATION_ROUTING_MISMATCHES)).rows;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new MenusService(
      db as unknown as DrizzleDB,
      {
        costsOf: () => Promise.resolve(new Map()),
      } as unknown as RecipesService,
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into kitchen_station (id, organization_id, name, sort_order) values
        ('bar', 'org', '吧台', 0), ('kitchen', 'org', '廚房', 1);
      insert into printer (id, organization_id, purpose, name, username, digest_ha1, is_default, kitchen_station_id) values
        ('bar', 'org', 'orderTicket', '吧台', 'biru-bar', 'ha1', true, 'bar'),
        ('kitchen', 'org', 'orderTicket', '廚房', 'biru-kitchen', 'ha1', false, 'kitchen');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into kitchen_station (id, organization_id, name, sort_order) values ('pastry', 'org', '甜點', 2);
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('other-org', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into kitchen_station (id, organization_id, name, sort_order) values ('other', 'other-org', '吧台', 0);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('新增、改設與清除分類的印表機時，工作站跟著變', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '餐點' },
      orderTicketPrinterId: 'kitchen',
    } as CreateMenuSectionDto);
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: 'kitchen',
      kitchen_station_id: 'kitchen',
    });

    await service.updateMenuSection({
      where: { id: section.id },
      data: { orderTicketPrinterId: 'bar' },
    });
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: 'bar',
      kitchen_station_id: 'bar',
    });

    await service.updateMenuSection({
      where: { id: section.id },
      data: { orderTicketPrinterId: null },
    });
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: null,
    });
    await expect(mismatches()).resolves.toEqual([]);
  });

  it('新增、改設與清除品項的印表機時，工作站跟著變；沒帶印表機的更新不動它', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '飲品' },
      orderTicketPrinterId: 'bar',
    } as CreateMenuSectionDto);
    const item = await service.createMenuItem(section.id, 'org', {
      name: { 'zh-TW': '烤布蕾拿鐵' },
      orderTicketPrinterId: 'kitchen',
    } as CreateMenuItemDto);
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: 'kitchen',
      kitchen_station_id: 'kitchen',
    });
    await expect(mismatches()).resolves.toEqual([]);

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { name: { 'zh-TW': '焦糖拿鐵' } },
    });
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: 'kitchen',
      kitchen_station_id: 'kitchen',
    });

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { orderTicketPrinterId: null },
    });
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: null,
    });
    await expect(mismatches()).resolves.toEqual([]);
  });

  it('直接寫入分類與品項的工作站時，印表機改成該工作站的印表機，沒有就清空', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '甜點' },
      kitchenStationId: 'pastry',
    } as CreateMenuSectionDto);
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: 'pastry',
    });

    await service.updateMenuSection({
      where: { id: section.id },
      data: { kitchenStationId: 'bar' },
    });
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: 'bar',
      kitchen_station_id: 'bar',
    });

    const item = await service.createMenuItem(section.id, 'org', {
      name: { 'zh-TW': '可麗露' },
      kitchenStationId: 'kitchen',
    } as CreateMenuItemDto);
    expect(item).toMatchObject({
      kitchenStationId: 'kitchen',
      orderTicketPrinterId: 'kitchen',
    });

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { kitchenStationId: 'pastry' },
    });
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: 'pastry',
    });
    await expect(mismatches()).resolves.toEqual([]);

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { kitchenStationId: null },
    });
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: null,
    });
  });

  it('其他門市的工作站回 404，和印表機同時送出回 400', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '輕食' },
    } as CreateMenuSectionDto);

    await expect(
      service.createMenuSection('menu', {
        name: { 'zh-TW': '外帶' },
        kitchenStationId: 'other',
      } as CreateMenuSectionDto),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'kitchenStationNotFound' },
    });
    await expect(
      service.createMenuItem(section.id, 'org', {
        name: { 'zh-TW': '三明治' },
        kitchenStationId: 'other',
      } as CreateMenuItemDto),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'kitchenStationNotFound' },
    });
    await expect(
      service.updateMenuSection({
        where: { id: section.id },
        data: { kitchenStationId: 'bar', orderTicketPrinterId: 'bar' },
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'kitchenStationWithPrinter' },
    });
    await expect(
      service.createMenuItem(section.id, 'org', {
        name: { 'zh-TW': '三明治' },
        kitchenStationId: null,
        orderTicketPrinterId: 'bar',
      } as CreateMenuItemDto),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'kitchenStationWithPrinter' },
    });
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: null,
    });
  });

  it('指定獨立工作站後，帶著沒變的 orderTicketPrinterId 更新其他欄位，工作站仍保留', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '烘焙' },
      kitchenStationId: 'pastry',
    } as CreateMenuSectionDto);
    await service.updateMenuSection({
      where: { id: section.id },
      data: { name: { 'zh-TW': '烘焙點心' }, orderTicketPrinterId: null },
    });
    await expect(stationsOf('menu_section', section.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: 'pastry',
    });

    const item = await service.createMenuItem(section.id, 'org', {
      name: { 'zh-TW': '司康' },
      kitchenStationId: 'pastry',
    } as CreateMenuItemDto);
    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { name: { 'zh-TW': '原味司康' }, orderTicketPrinterId: null },
    });
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: null,
      kitchen_station_id: 'pastry',
    });

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { kitchenStationId: 'bar', orderTicketPrinterId: null },
    });
    await expect(stationsOf('menu_item', item.id)).resolves.toEqual({
      order_ticket_printer_id: 'bar',
      kitchen_station_id: 'bar',
    });
    await expect(mismatches()).resolves.toEqual([]);
  });
});
