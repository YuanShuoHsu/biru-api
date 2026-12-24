import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { DiningTablesService } from './dining-tables.service.js';

describe('DiningTablesService（PGlite）', () => {
  let client: PGlite;
  let service: DiningTablesService;

  const seats = { maxPartySize: 4, minPartySize: 1 };
  const numbers = async (organizationId = 'org') =>
    (await service.findAll(organizationId)).tables.map(
      ({ tableNumber }) => tableNumber,
    );
  const idsOf = async (...tableNumbers: number[]) =>
    (await service.findAll('org')).tables
      .filter(({ tableNumber }) => tableNumbers.includes(tableNumber))
      .map(({ id }) => id);
  const book = (
    id: string,
    tableNumbers: number[],
    { from = '+2 hours', status = 'booked', to = '+4 hours' } = {},
  ) =>
    client.exec(`
      insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, name, status, cancel_reason, cancelled_at)
      values ('${id}', 'org', 'u1', current_date, now() + interval '${from}', now() + interval '${to}', 2, '王小明', '${status}',
        ${status === 'cancelled' ? "'customer', now()" : 'null, null'});
      ${tableNumbers
        .map(
          (tableNumber) => `
            insert into reservation_table (id, reservation_id, organization_id, table_number, start_at, end_at, status)
            values ('${id}-${tableNumber}', '${id}', 'org', ${tableNumber}, now() + interval '${from}', now() + interval '${to}', '${status}');`,
        )
        .join('')}
    `);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DiningTablesService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user", deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email) values ('u1', '王小明', '小明', 'u1@example.com');
    `);
  });

  it('一次新增多張桌，桌號不必連續，依桌號排序', async () => {
    await service.create('org', { ...seats, tableNumbers: [12, 1, 3] });
    await service.create('other', { ...seats, tableNumbers: [1] });

    await expect(numbers()).resolves.toEqual([1, 3, 12]);
    await expect(numbers('other')).resolves.toEqual([1]);
  });

  it('內用桌數跟著最大的桌號走，全部刪除後不開放內用', async () => {
    const tableCount = async () =>
      (
        await client.query<{ dine_in_table_count: number | null }>(
          `select dine_in_table_count from organization where id = 'org'`,
        )
      ).rows[0].dine_in_table_count;

    await service.create('org', { ...seats, tableNumbers: [1, 2, 12] });
    await expect(tableCount()).resolves.toBe(12);

    await service.remove('org', await idsOf(12));
    await expect(tableCount()).resolves.toBe(2);

    await service.remove('org', await idsOf(1, 2));
    await expect(tableCount()).resolves.toBeNull();
  });

  it('有桌號已存在時整批不新增', async () => {
    await service.create('org', { ...seats, tableNumbers: [1, 2] });

    await expect(
      service.create('org', { ...seats, tableNumbers: [2, 3] }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'diningTableNumberTaken' },
    });
    await expect(numbers()).resolves.toEqual([1, 2]);
  });

  it('一次修改多張桌的人數範圍；最少人數大於最多人數、其他門市的桌位都拒絕', async () => {
    await service.create('org', { ...seats, tableNumbers: [1, 2, 3] });

    await service.update('org', {
      ids: await idsOf(1, 3),
      maxPartySize: 6,
      minPartySize: 3,
    });
    expect(
      (await service.findAll('org')).tables.map(
        ({ maxPartySize, minPartySize }) => [minPartySize, maxPartySize],
      ),
    ).toEqual([
      [3, 6],
      [1, 4],
      [3, 6],
    ]);

    await expect(
      service.update('org', {
        ids: await idsOf(1),
        maxPartySize: 2,
        minPartySize: 3,
      }),
    ).rejects.toMatchObject({
      response: { code: 'diningTablePartySizeInvalid' },
    });
    await expect(
      service.update('other', { ...seats, ids: await idsOf(1) }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('併桌組合不分順序，不能重複，也不能有不存在的桌號', async () => {
    await service.create('org', { ...seats, tableNumbers: [1, 2, 3] });
    await service.createCombination('org', { tableNumbers: [2, 1] });

    expect((await service.findAll('org')).combinations).toEqual([
      { id: expect.any(String), maxPartySize: 8, tableNumbers: [1, 2] },
    ]);
    await expect(
      service.createCombination('org', { tableNumbers: [1, 2] }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'diningTableCombinationTaken' },
    });
    await expect(
      service.createCombination('org', { tableNumbers: [3, 9] }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'diningTableNumberUnknown' },
    });
  });

  it('刪除併桌組合；其他門市的組合回 404', async () => {
    await service.create('org', { ...seats, tableNumbers: [1, 2] });
    await service.createCombination('org', { tableNumbers: [1, 2] });
    const [{ id }] = (await service.findAll('org')).combinations;

    await expect(
      service.removeCombinations('other', [id]),
    ).rejects.toMatchObject({ status: 404 });
    await service.removeCombinations('org', [id]);

    expect((await service.findAll('org')).combinations).toEqual([]);
  });

  it('刪除桌位時一起刪除含這張桌的組合，3D 配置只拿掉桌號', async () => {
    const item = {
      depth: 1,
      elevation: 0,
      floor: 'ground',
      height: 1,
      kind: 'seat',
      label: '桌',
      width: 1,
      x: 0,
      z: 0,
    };
    await service.create('org', { ...seats, tableNumbers: [1, 2, 3] });
    await service.createCombination('org', { tableNumbers: [1, 2] });
    await service.createCombination('org', { tableNumbers: [2, 3] });
    await client.query(
      `insert into store_layout (organization_id, data) values ('org', $1)`,
      [
        JSON.stringify({
          items: [
            { ...item, tableNumber: 1 },
            { ...item, tableNumber: 2 },
            item,
          ],
          seats: [],
        }),
      ],
    );

    await service.remove('org', await idsOf(1));

    const { combinations, tables } = await service.findAll('org');
    expect(tables.map(({ tableNumber }) => tableNumber)).toEqual([2, 3]);
    expect(combinations.map(({ tableNumbers }) => tableNumbers)).toEqual([
      [2, 3],
    ]);
    const { rows } = await client.query<{ data: unknown }>(
      `select data from store_layout`,
    );
    expect(rows[0].data).toEqual({
      items: [item, { ...item, tableNumber: 2 }, item],
      seats: [],
    });
  });

  it('還有未結束的訂位（含併桌）時拒絕刪除並列出訂位', async () => {
    await service.create('org', { ...seats, tableNumbers: [1, 2, 3] });
    await book('r1', [2, 1]);
    await book('past', [3], { from: '-4 hours', to: '-2 hours' });
    await book('cancelled', [3], { status: 'cancelled' });

    await expect(
      service.remove('org', await idsOf(1, 3)),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'diningTableHasReservations',
        reservations: [
          { id: 'r1', name: '王小明', partySize: 2, tableNumbers: [1, 2] },
        ],
      },
    });
    await expect(numbers()).resolves.toEqual([1, 2, 3]);

    await service.remove('org', await idsOf(3));
    await expect(numbers()).resolves.toEqual([1, 2]);
  });

  describe('reservation_table 的排除約束', () => {
    it('同一桌同時段不能重疊，前後相接可以', async () => {
      await book('r1', [1]);

      await expect(
        book('r2', [1], { from: '+3 hours', to: '+5 hours' }),
      ).rejects.toMatchObject({ code: '23P01' });
      await expect(book('r3', [2])).resolves.toBeDefined();
      await expect(
        client.exec(`
          insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size)
          select 'r4', 'org', 'u1', service_date, end_at, end_at + interval '2 hours', 2 from reservation where id = 'r1';
          insert into reservation_table (id, reservation_id, organization_id, table_number, start_at, end_at, status)
          select 'r4-1', 'r4', 'org', 1, start_at, end_at, status from reservation where id = 'r4';
        `),
      ).resolves.toBeDefined();
    });

    it('訂位狀態改變時桌位的狀態跟著改，取消後釋出、改回時再檢查一次', async () => {
      await book('r1', [1]);
      await client.exec(
        `update reservation set status = 'noShow' where id = 'r1'`,
      );

      const { rows } = await client.query(
        `select status from reservation_table where reservation_id = 'r1'`,
      );
      expect(rows).toEqual([{ status: 'noShow' }]);

      await book('r2', [1]);
      await expect(
        client.exec(`update reservation set status = 'booked' where id = 'r1'`),
      ).rejects.toMatchObject({ code: '23P01' });
    });
  });
});
