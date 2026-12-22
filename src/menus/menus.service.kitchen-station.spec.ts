import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import type { CreateMenuItemDto } from './dto/create-menu-item.dto.js';
import type { CreateMenuSectionDto } from './dto/create-menu-section.dto.js';
import { MenusService } from './menus.service.js';

describe('MenusService 指定分類與品項的工作站', () => {
  let client: PGlite;
  let service: MenusService;

  const stationOf = async (table: 'menu_item' | 'menu_section', id: string) =>
    (
      await client.query<{ kitchen_station_id: string | null }>(
        `select kitchen_station_id from ${table} where id = $1`,
        [id],
      )
    ).rows[0].kitchen_station_id;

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

  it('新增、改設與清除分類的工作站', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '甜點' },
      kitchenStationId: 'pastry',
    } as CreateMenuSectionDto);
    await expect(stationOf('menu_section', section.id)).resolves.toBe('pastry');

    await service.updateMenuSection({
      where: { id: section.id },
      data: { kitchenStationId: 'bar' },
    });
    await expect(stationOf('menu_section', section.id)).resolves.toBe('bar');

    await service.updateMenuSection({
      where: { id: section.id },
      data: { name: { 'zh-TW': '烘焙點心' } },
    });
    await expect(stationOf('menu_section', section.id)).resolves.toBe('bar');

    await service.updateMenuSection({
      where: { id: section.id },
      data: { kitchenStationId: null },
    });
    await expect(stationOf('menu_section', section.id)).resolves.toBeNull();
  });

  it('新增、改設與清除品項的工作站；沒帶工作站的更新不動它', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '飲品' },
    } as CreateMenuSectionDto);
    const item = await service.createMenuItem(section.id, 'org', {
      name: { 'zh-TW': '烤布蕾拿鐵' },
      kitchenStationId: 'kitchen',
    } as CreateMenuItemDto);
    expect(item).toMatchObject({ kitchenStationId: 'kitchen' });

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { name: { 'zh-TW': '焦糖拿鐵' } },
    });
    await expect(stationOf('menu_item', item.id)).resolves.toBe('kitchen');

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { kitchenStationId: 'bar' },
    });
    await expect(stationOf('menu_item', item.id)).resolves.toBe('bar');

    await service.updateMenuItem({
      where: { id: item.id },
      organizationId: 'org',
      data: { kitchenStationId: null },
    });
    await expect(stationOf('menu_item', item.id)).resolves.toBeNull();
  });

  it('其他門市的工作站與不存在的品項回 404', async () => {
    const section = await service.createMenuSection('menu', {
      name: { 'zh-TW': '輕食' },
    } as CreateMenuSectionDto);
    const item = await service.createMenuItem(section.id, 'org', {
      name: { 'zh-TW': '三明治' },
    } as CreateMenuItemDto);
    const notFound = {
      status: 404,
      response: { code: 'kitchenStationNotFound' },
    };

    await expect(
      service.createMenuSection('menu', {
        name: { 'zh-TW': '外帶' },
        kitchenStationId: 'other',
      } as CreateMenuSectionDto),
    ).rejects.toMatchObject(notFound);
    await expect(
      service.updateMenuSection({
        where: { id: section.id },
        data: { kitchenStationId: 'other' },
      }),
    ).rejects.toMatchObject(notFound);
    await expect(
      service.createMenuItem(section.id, 'org', {
        name: { 'zh-TW': '沙拉' },
        kitchenStationId: 'other',
      } as CreateMenuItemDto),
    ).rejects.toMatchObject(notFound);
    await expect(
      service.updateMenuItem({
        where: { id: item.id },
        organizationId: 'org',
        data: { kitchenStationId: 'other' },
      }),
    ).rejects.toMatchObject(notFound);
    await expect(
      service.updateMenuItem({
        where: { id: 'missing' },
        organizationId: 'org',
        data: { kitchenStationId: 'bar' },
      }),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'menuItemNotFound' },
    });
    await expect(stationOf('menu_section', section.id)).resolves.toBeNull();
    await expect(stationOf('menu_item', item.id)).resolves.toBeNull();
  });
});
