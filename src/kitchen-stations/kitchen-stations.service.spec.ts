import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { KitchenStationsService } from './kitchen-stations.service.js';

describe('KitchenStationsService（PGlite）', () => {
  let client: PGlite;
  let service: KitchenStationsService;
  let deletedRecords: DeletedRecordsService;

  const names = async (organizationId: string) =>
    (await service.findAll(organizationId)).map(({ name, sortOrder }) => ({
      name,
      sortOrder,
    }));

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new KitchenStationsService(db as unknown as DrizzleDB);
    deletedRecords = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
    `);
  });

  it('新增排在最後，列表依排序與名稱', async () => {
    await client.exec(
      `insert into kitchen_station (id, organization_id, name, sort_order) values ('legacy', 'org', '吧台', 3)`,
    );

    const created = await service.create('org', '廚房');
    await service.create('other', '外場');

    expect(created).toMatchObject({ name: '廚房', sortOrder: 4 });
    await expect(names('org')).resolves.toEqual([
      { name: '吧台', sortOrder: 3 },
      { name: '廚房', sortOrder: 4 },
    ]);
    await expect(names('other')).resolves.toEqual([
      { name: '外場', sortOrder: 0 },
    ]);
  });

  it('改名；同門市名稱重複回 409，其他門市可以同名', async () => {
    const bar = await service.create('org', '吧台');
    const kitchen = await service.create('org', '廚房');

    await expect(service.create('org', '吧台')).rejects.toMatchObject({
      status: 409,
      response: { code: 'kitchenStationNameTaken' },
    });
    await expect(
      service.rename('org', kitchen.id, '吧台'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'kitchenStationNameTaken' },
    });
    await expect(service.create('other', '吧台')).resolves.toMatchObject({
      name: '吧台',
    });

    await expect(
      service.rename('org', kitchen.id, '熱食'),
    ).resolves.toMatchObject({ id: kitchen.id, name: '熱食' });
    await expect(names('org')).resolves.toEqual([
      { name: '吧台', sortOrder: 0 },
      { name: '熱食', sortOrder: 1 },
    ]);
    expect(bar.id).not.toBe(kitchen.id);
  });

  it('其他門市的工作站改名與刪除都回 404', async () => {
    const station = await service.create('other', '吧台');

    await expect(
      service.rename('org', station.id, '廚房'),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'kitchenStationNotFound' },
    });
    await expect(service.remove('org', station.id)).rejects.toMatchObject({
      status: 404,
      response: { code: 'kitchenStationNotFound' },
    });
    await expect(names('other')).resolves.toEqual([
      { name: '吧台', sortOrder: 0 },
    ]);
  });

  it('刪除時分類與品項改為不指定工作站，並留存到 deleted_record', async () => {
    const station = await service.create('org', '甜點');
    await client.exec(`
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_section (id, name) values ('food', '{"zh-TW":"餐點"}');
      insert into menu_section (id, menu_id, catalog_section_id, kitchen_station_id) values ('food', 'menu', 'food', '${station.id}');
      insert into catalog_item (id, catalog_section_id, name) values ('cake', 'food', '{"zh-TW":"蛋糕"}');
      insert into menu_item (id, menu_id, catalog_item_id, kitchen_station_id) values ('cake', 'menu', 'cake', '${station.id}');
    `);

    await service.remove('org', station.id);

    await expect(names('org')).resolves.toEqual([]);
    const linked = await client.query(
      `select kitchen_station_id from menu_section union all select kitchen_station_id from menu_item`,
    );
    expect(linked.rows).toEqual([
      { kitchen_station_id: null },
      { kitchen_station_id: null },
    ]);
    const captured = await client.query(
      `select record_id from deleted_record where table_name = 'kitchen_station'`,
    );
    expect(captured.rows).toEqual([{ record_id: station.id }]);
  });

  it('刪除的工作站可由能管理門市設定的成員還原', async () => {
    const station = await service.create('org', '甜點');
    await service.remove('org', station.id);
    const {
      rows: [{ batch_id: batchId }],
    } = await client.query<{ batch_id: number }>(
      `select batch_id from deleted_record where record_id = $1`,
      [station.id],
    );
    const actor = { id: 'admin', name: 'admin', email: 'admin@example.com' };

    await expect(
      deletedRecords.restore([batchId], actor, {
        organizationId: 'org',
        role: 'member',
        closed: false,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await deletedRecords.restore([batchId], actor, {
      organizationId: 'org',
      role: 'admin',
      closed: false,
    });
    await expect(service.findAll('org')).resolves.toMatchObject([
      { id: station.id, name: '甜點' },
    ]);
  });

  it('還原時接回仍未指定工作站的分類與品項，不蓋掉後來改選的，異動紀錄不含引用', async () => {
    const station = await service.create('org', '甜點');
    const bar = await service.create('org', '吧台');
    await client.exec(`
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_section (id, name) values ('food', '{"zh-TW":"餐點"}');
      insert into menu_section (id, menu_id, catalog_section_id, kitchen_station_id) values ('food', 'menu', 'food', '${station.id}');
      insert into catalog_item (id, catalog_section_id, name) values
        ('cake', 'food', '{"zh-TW":"蛋糕"}'),
        ('cookie', 'food', '{"zh-TW":"餅乾"}'),
        ('gone', 'food', '{"zh-TW":"布丁"}'),
        ('unassigned', 'food', '{"zh-TW":"麵包"}');
      insert into menu_item (id, menu_id, catalog_item_id, kitchen_station_id) values
        ('cake', 'menu', 'cake', '${station.id}'),
        ('cookie', 'menu', 'cookie', '${station.id}'),
        ('gone', 'menu', 'gone', '${station.id}'),
        ('unassigned', 'menu', 'unassigned', null);
    `);

    await service.remove('org', station.id);
    await client.exec(`
      update menu_item set kitchen_station_id = '${bar.id}' where id = 'cookie';
      delete from menu_item where id = 'gone';
    `);
    const {
      rows: [{ batch_id: batchId }],
    } = await client.query<{ batch_id: number }>(
      `select batch_id from deleted_record where record_id = $1`,
      [station.id],
    );
    await deletedRecords.restore([batchId], {
      id: 'admin',
      name: 'admin',
      email: 'admin@example.com',
    });

    const linked = await client.query(
      `select id, kitchen_station_id from menu_section union all select id, kitchen_station_id from menu_item order by id`,
    );
    expect(linked.rows).toEqual([
      { id: 'cake', kitchen_station_id: station.id },
      { id: 'cookie', kitchen_station_id: bar.id },
      { id: 'food', kitchen_station_id: station.id },
      { id: 'unassigned', kitchen_station_id: null },
    ]);
    const {
      rows: [{ changes }],
    } = await client.query<{ changes: Record<string, unknown> }>(
      `select changes from audit_log where resource_id = $1`,
      [station.id],
    );
    expect(changes).toHaveProperty('name');
    expect(JSON.stringify(changes)).not.toMatch(/references|cake/i);
  });
});
