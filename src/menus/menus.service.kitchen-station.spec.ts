import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import { MenusService } from './menus.service.js';

describe('MenusService 指定品項的工作站', () => {
  let client: PGlite;
  let service: MenusService;

  const stationOf = async (id: string) =>
    (
      await client.query<{ kitchen_station_id: string | null }>(
        `select kitchen_station_id from menu_item where id = $1`,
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
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('other-org', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into kitchen_station (id, organization_id, name, sort_order) values ('other', 'other-org', '吧台', 0);
      insert into catalog_section (id, name) values ('drinks', '{"zh-TW":"飲品"}');
      insert into menu_section (id, menu_id, catalog_section_id) values ('drinks', 'menu', 'drinks');
      insert into catalog_item (id, catalog_section_id, name) values
        ('latte', 'drinks', '{"zh-TW":"烤布蕾拿鐵"}'),
        ('sandwich', 'drinks', '{"zh-TW":"三明治"}');
      insert into menu_item (id, menu_id, catalog_item_id, kitchen_station_id) values
        ('latte', 'menu', 'latte', 'kitchen'),
        ('sandwich', 'menu', 'sandwich', null);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('改設與清除品項的工作站；沒帶工作站的更新不動它', async () => {
    await service.updateMenuItem({
      where: { id: 'latte' },
      organizationId: 'org',
      data: { availableModes: ['pickup'] },
    });
    await expect(stationOf('latte')).resolves.toBe('kitchen');

    await service.updateMenuItem({
      where: { id: 'latte' },
      organizationId: 'org',
      data: { kitchenStationId: 'bar' },
    });
    await expect(stationOf('latte')).resolves.toBe('bar');

    await service.updateMenuItem({
      where: { id: 'latte' },
      organizationId: 'org',
      data: { kitchenStationId: null },
    });
    await expect(stationOf('latte')).resolves.toBeNull();
  });

  it('其他門市的工作站與不存在的品項回 404', async () => {
    const notFound = {
      status: 404,
      response: { code: 'kitchenStationNotFound' },
    };

    await expect(
      service.updateMenuItem({
        where: { id: 'sandwich' },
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
    await expect(stationOf('sandwich')).resolves.toBeNull();
  });
});
