import { readFileSync } from 'fs';

import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nModule, I18nService } from 'nestjs-i18n';
import { join } from 'node:path';

import { migrateStore } from '../../scripts/menu-catalog-migration.js';
import { KITCHEN_STATION_ROUTING_MISMATCHES } from '../../test/kitchen-station-routing.js';
import { createPGlite } from '../../test/pglite.js';

import * as schema from '../db/schema/index.js';
import { deletedRecord } from '../db/schema/deleted-records.js';
import { kitchenStation } from '../db/schema/kitchen-stations.js';
import {
  orderTicketJob,
  printer as printerTable,
} from '../db/schema/printers.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { PrintersService } from '../printers/printers.service.js';

import {
  OrderTicketService,
  orderTicketPrinterIdsOf,
} from './order-ticket.service.js';

describe('OrderTicketService 出單機（PGlite）', () => {
  const ORG = 'org-1';

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: OrderTicketService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrderTicketService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
      {
        t: (key: string, options?: { args?: Record<string, string> }) =>
          options?.args ? `${key} ${Object.values(options.args).join()}` : key,
      } as unknown as I18nService<I18nTranslations>,
      new PrintersService(
        db as unknown as DrizzleDB,
        {
          getOrThrow: () => 'http://api.test',
        } as unknown as ConfigService,
      ),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate printer, organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
  });

  const printers = () =>
    db
      .select({ isDefault: printerTable.isDefault, name: printerTable.name })
      .from(printerTable)
      .where(eq(printerTable.organizationId, ORG))
      .orderBy(asc(printerTable.createdAt), asc(printerTable.id));

  it('一次新增多台時只有一台成為預設', async () => {
    await Promise.all(
      ['吧台', '廚房', '外帶'].map((name) =>
        service.createPrinter('biru', name),
      ),
    );

    const rows = await printers();
    expect(rows).toHaveLength(3);
    expect(rows.filter(({ isDefault }) => isDefault)).toHaveLength(1);
  });

  it('設為預設會取消原本的預設', async () => {
    await service.createPrinter('biru', '吧台');
    const kitchen = await service.createPrinter('biru', '廚房');

    await service.setDefaultPrinter('biru', kitchen.id);

    expect(await printers()).toEqual([
      { isDefault: false, name: '吧台' },
      { isDefault: true, name: '廚房' },
    ]);
  });

  it('移除預設的出單機並改設另一台為預設後，仍恰好一台是預設', async () => {
    const bar = await service.createPrinter('biru', '吧台');
    await service.createPrinter('biru', '廚房');
    const takeout = await service.createPrinter('biru', '外帶');

    await Promise.all([
      service.deletePrinter('biru', bar.id),
      service.setDefaultPrinter('biru', takeout.id),
    ]);

    const rows = await printers();
    expect(rows.map(({ name }) => name)).toEqual(['廚房', '外帶']);
    expect(rows.filter(({ isDefault }) => isDefault)).toHaveLength(1);
  });

  it('同店已有同名的出單機時拒絕新增', async () => {
    await service.createPrinter('biru', '吧台');

    await expect(service.createPrinter('biru', '吧台')).rejects.toMatchObject({
      response: { code: 'printerNameTaken' },
      status: 409,
    });
    expect(await printers()).toHaveLength(1);
  });

  it('不同店可以用同一個名稱', async () => {
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org-2', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await service.createPrinter('biru', '吧台');

    await expect(
      service.createPrinter('biru-2', '吧台'),
    ).resolves.toMatchObject({ name: '吧台' });
  });

  it('改名', async () => {
    const bar = await service.createPrinter('biru', '吧台');

    await expect(
      service.renamePrinter('biru', bar.id, '手搖吧台'),
    ).resolves.toMatchObject({ id: bar.id, isDefault: true, name: '手搖吧台' });
    expect(await printers()).toEqual([{ isDefault: true, name: '手搖吧台' }]);
  });

  it('改成同店另一台的名稱時拒絕', async () => {
    const bar = await service.createPrinter('biru', '吧台');
    await service.createPrinter('biru', '廚房');

    await expect(
      service.renamePrinter('biru', bar.id, '廚房'),
    ).rejects.toMatchObject({
      response: { code: 'printerNameTaken' },
      status: 409,
    });
    expect((await printers()).map(({ name }) => name)).toEqual([
      '吧台',
      '廚房',
    ]);
  });

  it('改名不存在或別店的出單機時回 404', async () => {
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org-2', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    const elsewhere = await service.createPrinter('biru-2', '吧台');

    for (const printerId of [elsewhere.id, 'missing'])
      await expect(
        service.renamePrinter('biru', printerId, '廚房'),
      ).rejects.toMatchObject({
        response: { code: 'printerNotFound' },
        status: 404,
      });
  });

  describe('工作站隨出單機建立、改名與移除', () => {
    const stations = () =>
      db
        .select({
          id: kitchenStation.id,
          name: kitchenStation.name,
          sortOrder: kitchenStation.sortOrder,
        })
        .from(kitchenStation)
        .where(eq(kitchenStation.organizationId, ORG))
        .orderBy(asc(kitchenStation.sortOrder));

    const mismatches = async () =>
      (await client.query(KITCHEN_STATION_ROUTING_MISMATCHES)).rows;

    const mappingsOf = async (table: 'menu_item' | 'menu_section') =>
      (
        await client.query(
          `select id, order_ticket_printer_id, kitchen_station_id from ${table} order by id`,
        )
      ).rows;

    it('新增時建同名工作站排在最後，改名時同步改名', async () => {
      const bar = await service.createPrinter('biru', '吧台');
      const kitchen = await service.createPrinter('biru', '廚房');

      expect(await stations()).toEqual([
        { id: bar.id, name: '吧台', sortOrder: 0 },
        { id: kitchen.id, name: '廚房', sortOrder: 1 },
      ]);
      expect(
        await db
          .select({ kitchenStationId: printerTable.kitchenStationId })
          .from(printerTable)
          .where(eq(printerTable.id, kitchen.id)),
      ).toEqual([{ kitchenStationId: kitchen.id }]);

      await service.renamePrinter('biru', kitchen.id, '熱食');

      expect(await stations()).toEqual([
        { id: bar.id, name: '吧台', sortOrder: 0 },
        { id: kitchen.id, name: '熱食', sortOrder: 1 },
      ]);
      await expect(mismatches()).resolves.toEqual([]);
    });

    it('移除時一併刪掉工作站（工作站的刪除會留存），品項與分類的兩個欄位一起清空，之後還原的品項也一樣', async () => {
      const bar = await service.createPrinter('biru', '吧台');
      const kitchen = await service.createPrinter('biru', '廚房');
      await client.exec(
        `insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
         insert into menu_section (id, menu_id, name, order_ticket_printer_id, kitchen_station_id) values
           ('food', 'menu', '{"zh-TW":"餐點"}', '${kitchen.id}', '${kitchen.id}');
         insert into menu_item (id, menu_id, menu_section_id, name, order_ticket_printer_id, kitchen_station_id) values
           ('pasta', 'menu', 'food', '{"zh-TW":"紅醬麵"}', null, null),
           ('toast', 'menu', 'food', '{"zh-TW":"吐司"}', '${kitchen.id}', '${kitchen.id}');`,
      );
      await client.exec(`delete from menu_item where id = 'toast'`);
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.recordId, 'toast'));

      await service.deletePrinter('biru', kitchen.id);

      expect(await stations()).toEqual([
        { id: bar.id, name: '吧台', sortOrder: 0 },
      ]);
      expect(
        await db
          .select({ tableName: deletedRecord.tableName })
          .from(deletedRecord)
          .where(eq(deletedRecord.recordId, kitchen.id)),
      ).toEqual([{ tableName: 'kitchen_station' }]);
      await expect(mappingsOf('menu_section')).resolves.toEqual([
        {
          id: 'food',
          order_ticket_printer_id: null,
          kitchen_station_id: null,
        },
      ]);

      await new DeletedRecordsService(
        db as unknown as DrizzleDB,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new EventEmitter2(),
        {} as never,
        {} as never,
      ).restore([batchId], {
        email: 'admin@example.com',
        id: 'admin',
        name: 'admin',
      });

      await expect(mappingsOf('menu_item')).resolves.toEqual([
        {
          id: 'pasta',
          order_ticket_printer_id: null,
          kitchen_station_id: null,
        },
        {
          id: 'toast',
          order_ticket_printer_id: null,
          kitchen_station_id: null,
        },
      ]);
      await expect(mismatches()).resolves.toEqual([]);

      await service.createPrinter('biru', '外帶');
      expect((await stations()).map(({ sortOrder }) => sortOrder)).toEqual([
        0, 1,
      ]);
    });

    it('名稱和既有工作站相同時拒絕新增與改名', async () => {
      const bar = await service.createPrinter('biru', '吧台');
      await client.exec(
        `insert into kitchen_station (id, organization_id, name, sort_order) values ('legacy', '${ORG}', 'biru-legacy', 1);
         insert into printer (id, organization_id, purpose, name, username, digest_ha1, kitchen_station_id) values
           ('legacy', '${ORG}', 'orderTicket', null, 'biru-legacy', 'ha1', 'legacy')`,
      );
      const taken = { response: { code: 'printerNameTaken' }, status: 409 };

      await expect(
        service.createPrinter('biru', 'biru-legacy'),
      ).rejects.toMatchObject(taken);
      await expect(
        service.renamePrinter('biru', bar.id, 'biru-legacy'),
      ).rejects.toMatchObject(taken);
      expect(await printers()).toEqual([
        { isDefault: true, name: '吧台' },
        { isDefault: false, name: null },
      ]);
    });
  });

  it('共享點餐的品項在工作單印出點餐人暱稱', async () => {
    const bar = await service.createPrinter('biru', '吧台');
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
       values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', $1, 200, 'OrderProcessing')`,
      [ORG],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, participant_nickname)
       values ('shared', 'o1', 'm1', '{}', 100, 1, '小熊'), ('plain', 'o1', 'm1', '{}', 100, 1, null)`,
    );
    await db.transaction((tx) =>
      service.enqueueOrder(tx as unknown as DrizzleDB, 'o1', ORG),
    );

    const printer = await db.query.printer.findFirst({
      where: eq(printerTable.id, bar.id),
    });
    const [entry] = await service.poll(printer!);

    expect(
      entry.receipt.match(/common\.orderTickets\.participant 小熊/g),
    ).toHaveLength(1);
  });

  it('點餐人暱稱裡的 $t(...) 照字面印出，不會被展開成其他翻譯', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
      ],
    }).compile();
    onTestFinished(() => moduleRef.close());
    const ticketService = new OrderTicketService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
      moduleRef.get<I18nService<I18nTranslations>>(I18nService),
      new PrintersService(
        db as unknown as DrizzleDB,
        {
          getOrThrow: () => 'http://api.test',
        } as unknown as ConfigService,
      ),
    );
    const bar = await ticketService.createPrinter('biru', '吧台');
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
       values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', $1, 100, 'OrderProcessing')`,
      [ORG],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, participant_nickname)
       values ('shared', 'o1', 'm1', '{}', 100, 1, '$t(common.orderTickets.refund)')`,
    );
    await db.transaction((tx) =>
      ticketService.enqueueOrder(tx as unknown as DrizzleDB, 'o1', ORG),
    );

    const printer = await db.query.printer.findFirst({
      where: eq(printerTable.id, bar.id),
    });
    const [entry] = await ticketService.poll(printer!);

    expect(entry.receipt).toContain('點餐人：$t(common.orderTickets.refund)');
  });

  describe('自備環保杯的品項收杯後才出單', () => {
    const ownCup = JSON.stringify([
      {
        customerProvidedCup: true,
        modifierGroupId: 'sealing',
        modifierGroupName: '封口方式',
        modifierId: 'own-cup',
        modifierName: '自備環保杯',
        priceAdjustment: '-5.00',
      },
    ]);

    const insertItem = (
      id: string,
      {
        addOns = null,
        cupReceivedAt = null,
        modifiers = null,
      }: {
        addOns?: string | null;
        cupReceivedAt?: Date | null;
        modifiers?: string | null;
      } = {},
    ) =>
      client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, add_ons, modifiers, cup_received_at)
         values ($1, 'o1', 'm1', '{}', 100, 1, $2, $3, $4)`,
        [id, addOns, modifiers, cupReceivedAt],
      );

    const enqueuedItemIds = async () => {
      await db.transaction((tx) =>
        service.enqueueOrder(tx as unknown as DrizzleDB, 'o1', ORG),
      );
      const jobs = await db
        .select({ orderItemIds: orderTicketJob.orderItemIds })
        .from(orderTicketJob)
        .where(eq(orderTicketJob.orderId, 'o1'));
      return jobs.flatMap(({ orderItemIds }) => orderItemIds).sort();
    };

    beforeEach(async () => {
      await service.createPrinter('biru', '吧台');
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
         values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', $1, 300, 'OrderProcessing')`,
        [ORG],
      );
    });

    it('還沒收杯的自備杯品項不出單，同張訂單其他品項照常出單', async () => {
      await insertItem('plain');
      await insertItem('own-cup', { modifiers: ownCup });
      await insertItem('own-cup-add-on', {
        addOns: JSON.stringify([
          {
            menuItemId: 'm2',
            menuItemName: '美式',
            modifiers: JSON.parse(ownCup),
            unitPrice: '60.00',
          },
        ]),
      });

      expect(await enqueuedItemIds()).toEqual(['plain']);
    });

    it('收杯後出單', async () => {
      await insertItem('own-cup', {
        cupReceivedAt: new Date(),
        modifiers: ownCup,
      });

      expect(await enqueuedItemIds()).toEqual(['own-cup']);
    });
  });

  describe('工作單依上架列與目錄分類鏈上的本店分類設定排給出單機', () => {
    const printerOf = async () =>
      Object.fromEntries(
        (
          await db
            .select({
              orderItemIds: orderTicketJob.orderItemIds,
              printerId: orderTicketJob.printerId,
            })
            .from(orderTicketJob)
            .where(eq(orderTicketJob.orderId, 'o1'))
        ).flatMap(({ orderItemIds, printerId }) =>
          orderItemIds.map((id) => [id, printerId]),
        ),
      );

    beforeEach(async () => {
      await client.exec(
        `insert into printer (id, organization_id, purpose, name, username, digest_ha1, is_default) values
           ('counter', '${ORG}', 'orderTicket', '櫃台', 'counter', 'ha1', true),
           ('bar', '${ORG}', 'orderTicket', '吧台', 'bar', 'ha1', false),
           ('kitchen', '${ORG}', 'orderTicket', '廚房', 'kitchen', 'ha1', false);
         insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
         insert into menu_section (id, menu_id, name, order_ticket_printer_id) values
           ('drinks', 'menu', '{"zh-TW":"飲品"}', 'bar'),
           ('food', 'menu', '{"zh-TW":"餐點"}', null);
         insert into menu_section (id, menu_id, name, parent_section_id, order_ticket_printer_id) values
           ('tea', 'menu', '{"zh-TW":"茶"}', 'drinks', null),
           ('pastry', 'menu', '{"zh-TW":"甜點"}', 'food', null);
         insert into menu_item (id, menu_id, menu_section_id, name, order_ticket_printer_id) values
           ('latte', 'menu', 'drinks', '{"zh-TW":"拿鐵"}', null),
           ('oolong', 'menu', 'tea', '{"zh-TW":"烏龍"}', null),
           ('soda', 'menu', 'drinks', '{"zh-TW":"汽水"}', 'kitchen'),
           ('scone', 'menu', 'pastry', '{"zh-TW":"司康"}', null);`,
      );
      await migrateStore(db as unknown as DrizzleDB, 'menu', null, {
        apply: true,
        log: () => {},
      });
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
         values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', $1, 300, 'OrderProcessing')`,
        [ORG],
      );
    });

    const insertItems = async (menuItemIds: string[]) => {
      for (const menuItemId of menuItemIds)
        await client.query(
          `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity)
           values ($1, 'o1', $1, '{}', 100, 1)`,
          [menuItemId],
        );
      await db.transaction((tx) =>
        service.enqueueOrder(tx as unknown as DrizzleDB, 'o1', ORG),
      );
    };

    it('搬移後照舊：品項自己的設定，否則最近一層有設定的上層分類，否則預設', async () => {
      await insertItems(['latte', 'oolong', 'soda', 'scone']);

      expect(await printerOf()).toEqual({
        latte: 'bar',
        oolong: 'bar',
        soda: 'kitchen',
        scone: 'counter',
      });
    });

    it('只在目錄的品項（上架列沒有舊分類）沿目錄分類鏈找本店的分類設定', async () => {
      await client.exec(
        `insert into catalog_section (id, name) values ('coffee', '{"zh-TW":"咖啡"}');
         update catalog_section set parent_catalog_section_id = 'drinks' where id = 'coffee';
         insert into catalog_item (id, catalog_section_id, name) values
           ('mocha', 'coffee', '{"zh-TW":"摩卡"}'),
           ('cookie', 'food', '{"zh-TW":"餅乾"}');
         insert into menu_item (id, menu_id, catalog_item_id, name) values
           ('mocha-listing', 'menu', 'mocha', '{"zh-TW":"摩卡"}'),
           ('cookie-listing', 'menu', 'cookie', '{"zh-TW":"餅乾"}');
         update menu_section set order_ticket_printer_id = 'kitchen' where id = 'pastry';`,
      );

      await insertItems(['mocha-listing', 'cookie-listing', 'scone']);

      expect(await printerOf()).toEqual({
        'mocha-listing': 'bar',
        'cookie-listing': 'counter',
        scone: 'kitchen',
      });
    });

    it('分類設定的出單機不是本店的出單機時往上一層找', async () => {
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
         insert into printer (id, organization_id, purpose, name, username, digest_ha1) values
           ('elsewhere', 'other', 'orderTicket', '吧台', 'elsewhere', 'ha1');
         update menu_section set order_ticket_printer_id = 'elsewhere' where id = 'tea';`,
      );

      await insertItems(['oolong']);

      expect(await printerOf()).toEqual({ oolong: 'bar' });
    });
  });

  describe('補印只算已送出的正本', () => {
    let barId: string;

    const insertOriginal = (id: string, status: string, itemId = 'i1') =>
      client.query(
        `insert into order_ticket_job (id, order_id, organization_id, printer_id, kind, copy, status, order_item_ids)
         values ($1, 'o1', $2, $3, 'order', 'original', $4, array[$5])`,
        [id, ORG, barId, status, itemId],
      );

    beforeEach(async () => {
      barId = (await service.createPrinter('biru', '吧台')).id;
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
         values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', $1, 100, 'OrderProcessing')`,
        [ORG],
      );
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity)
         values ('i1', 'o1', 'm1', '{}', 100, 1)`,
      );
    });

    it('正本還在排隊時不能補印同一台，也不列在可補印的印表機', async () => {
      await insertOriginal('original', 'queued');

      await expect(
        service.reprint('biru', 'o1', [barId]),
      ).rejects.toMatchObject({ status: 404 });
      expect(
        orderTicketPrinterIdsOf(
          await db
            .select()
            .from(orderTicketJob)
            .where(eq(orderTicketJob.orderId, 'o1')),
        ),
      ).toEqual([]);
    });

    it('同一台有已印與排隊中的正本時，只補印已印那張的品項', async () => {
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity)
         values ('i2', 'o1', 'm1', '{}', 100, 1)`,
      );
      await insertOriginal('printed', 'printed');
      await insertOriginal('queued', 'queued', 'i2');

      await service.reprint('biru', 'o1', [barId]);

      const reprints = await db
        .select({ orderItemIds: orderTicketJob.orderItemIds })
        .from(orderTicketJob)
        .where(eq(orderTicketJob.copy, 'reprint'));
      expect(reprints).toEqual([{ orderItemIds: ['i1'] }]);
    });

    it.each(['sent', 'unknown', 'printed'])(
      '正本為 %s 時補印同一台的品項',
      async (status) => {
        await insertOriginal('original', status);

        await expect(
          service.reprint('biru', 'o1', [barId]),
        ).resolves.toMatchObject([{ status: 'queued' }]);
        const reprints = await db
          .select({ orderItemIds: orderTicketJob.orderItemIds })
          .from(orderTicketJob)
          .where(eq(orderTicketJob.copy, 'reprint'));
        expect(reprints).toEqual([{ orderItemIds: ['i1'] }]);
      },
    );
  });

  describe('工作單標出每杯的封口', () => {
    const zhTW: unknown = JSON.parse(
      readFileSync('src/i18n/zh-TW/common.json', 'utf8'),
    );
    const translated = () =>
      new OrderTicketService(
        db as unknown as DrizzleDB,
        new EventEmitter2(),
        {
          t: (key: string) =>
            key
              .split('.')
              .slice(1)
              .reduce<unknown>(
                (value, part) => (value as Record<string, unknown>)[part],
                zhTW,
              ),
        } as unknown as I18nService<I18nTranslations>,
        new PrintersService(
          db as unknown as DrizzleDB,
          {
            getOrThrow: () => 'http://api.test',
          } as unknown as ConfigService,
        ),
      );

    const insertItem = (
      id: string,
      servingTemperatureLevel: string,
      cupSeal: string | null,
      {
        addOns = null,
        modifiers = null,
      }: { addOns?: object[] | null; modifiers?: object[] | null } = {},
    ) =>
      client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, serving_temperature_level, cup_seal, add_ons, modifiers)
         values ($1, 'o1', 'm1', $1, 100, 1, $2, $3, $4, $5)`,
        [
          id,
          servingTemperatureLevel,
          cupSeal,
          addOns && JSON.stringify(addOns),
          modifiers && JSON.stringify(modifiers),
        ],
      );

    const detailLines = async () => {
      const ticketService = translated();
      await ticketService.createPrinter('biru', '吧台');
      await db.transaction((tx) =>
        ticketService.enqueueOrder(tx as unknown as DrizzleDB, 'o1', ORG),
      );
      const [registered] = await db.select().from(printerTable);
      const [entry] = await ticketService.poll(registered);
      return [...entry.receipt.matchAll(/<text> {3}(.*?)&#10;<\/text>/g)]
        .map(([, detail]) => detail)
        .sort();
    };

    beforeEach(async () => {
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
         values ('o1', '{"name":"王小明"}', 'counter', '1', 'Cash', $1, 300, 'OrderProcessing')`,
        [ORG],
      );
    });

    it('沒選封口的外帶飲品印出預設封口，加購飲品也印', async () => {
      await insertItem('hot', 'Hot', 'film', {
        addOns: [
          {
            cupSeal: 'film',
            menuItemId: 'm2',
            menuItemName: '紅茶',
            modifiers: [],
            servingTemperatureLevel: 'NoIce',
            unitPrice: '30.00',
          },
        ],
      });
      await insertItem('iced', 'RegularIce', 'film');
      await insertItem('old', 'LessIce', null);

      expect(await detailLines()).toEqual([
        '+ 紅茶 / 去冰 / 封膜',
        '少冰',
        '正常冰 / 封膜',
        '熱 / 封膜',
      ]);
    });

    it('客人選了封口選項時只印選項名稱，不重複印封口', async () => {
      await insertItem('chosen', 'LessIce', 'lid', {
        modifiers: [
          {
            cupSeal: 'lid',
            modifierGroupId: 'sealing',
            modifierGroupName: '封口方式',
            modifierId: 'lid',
            modifierName: '加杯蓋',
            priceAdjustment: null,
          },
        ],
      });

      expect(await detailLines()).toEqual(['少冰 / 加杯蓋']);
    });

    it('門市沒有包材設定時存的是 null：沒選封口不印，選了沒標封口的選項只印選項名稱', async () => {
      await insertItem('unchosen', 'RegularIce', null);
      await insertItem('untagged', 'LessIce', null, {
        modifiers: [
          {
            modifierGroupId: 'sealing',
            modifierGroupName: '封口方式',
            modifierId: 'lid',
            modifierName: '杯蓋',
            priceAdjustment: null,
          },
        ],
      });

      expect(await detailLines()).toEqual(['少冰 / 杯蓋', '正常冰']);
    });
  });
});
