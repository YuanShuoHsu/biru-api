import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { OrderTicketService } from '../orders/order-ticket.service.js';
import { PrintersService } from '../printers/printers.service.js';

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
    service = new KitchenStationsService(
      db as unknown as DrizzleDB,
      new OrderTicketService(
        db as unknown as DrizzleDB,
        { emit: vi.fn() } as unknown as EventEmitter2,
        { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
        new PrintersService(
          db as unknown as DrizzleDB,
          {
            getOrThrow: () => 'http://api.test',
          } as unknown as ConfigService,
        ),
      ),
    );
    deletedRecords = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      {} as never,
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate printer, organization, deleted_record cascade;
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
      insert into menu_section (id, menu_id, name, kitchen_station_id) values ('food', 'menu', '{"zh-TW":"餐點"}', '${station.id}');
      insert into menu_item (id, menu_id, menu_section_id, name, kitchen_station_id) values ('cake', 'menu', 'food', '{"zh-TW":"蛋糕"}', '${station.id}');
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

  it('刪除時比照移除工作單印表機：印表機一併刪除、預設改派、工作單取消或交給店員確認', async () => {
    await client.exec(`
      insert into kitchen_station (id, organization_id, name, sort_order) values ('bar', 'org', '吧台', 0), ('kitchen', 'org', '廚房', 1);
      insert into printer (id, organization_id, purpose, name, username, digest_ha1, is_default, kitchen_station_id) values
        ('bar', 'org', 'orderTicket', '吧台', 'biru-bar', 'ha1', true, 'bar'),
        ('kitchen', 'org', 'orderTicket', '廚房', 'biru-kitchen', 'ha1', false, 'kitchen'),
        ('invoice', 'org', 'invoice', null, 'biru-invoice', 'ha1', false, null);
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into menu_section (id, menu_id, name, kitchen_station_id, order_ticket_printer_id) values ('drinks', 'menu', '{"zh-TW":"飲品"}', 'bar', 'bar');
      insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
        values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', 'org', 100, 'OrderDelivered');
      insert into order_ticket_job (id, order_id, printer_id, organization_id, kind, copy, order_item_ids, status) values
        ('queued', 'o1', 'bar', 'org', 'order', 'original', '{}', 'queued'),
        ('sent', 'o1', 'bar', 'org', 'order', 'original', '{}', 'sent');
    `);

    await service.remove('org', 'bar');

    await expect(names('org')).resolves.toEqual([
      { name: '廚房', sortOrder: 1 },
    ]);
    const printers = await client.query(
      `select id, is_default from printer order by id`,
    );
    expect(printers.rows).toEqual([
      { id: 'invoice', is_default: false },
      { id: 'kitchen', is_default: true },
    ]);
    const section = await client.query(
      `select kitchen_station_id, order_ticket_printer_id from menu_section`,
    );
    expect(section.rows).toEqual([
      { kitchen_station_id: null, order_ticket_printer_id: null },
    ]);
    const jobs = await client.query(
      `select id, printer_id, status from order_ticket_job order by id`,
    );
    expect(jobs.rows).toEqual([
      { id: 'queued', printer_id: null, status: 'cancelled' },
      { id: 'sent', printer_id: null, status: 'unknown' },
    ]);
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
});
