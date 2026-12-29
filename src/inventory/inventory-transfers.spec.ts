import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  INVENTORY_TRANSFER_EVENT,
  type InventoryTransferEvent,
} from '../events/inventory-transfer.event.js';
import type { ImageStorageService } from '../images/image-storage.service.js';
import { InventoryReportService } from '../reports/inventory-report.service.js';

import type { ReceiveInventoryTransferDto } from './dto/inventory-transfer.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { IngredientTraceService } from './ingredient-trace.service.js';
import { IngredientsService } from './ingredients.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { InventoryTransfersService } from './inventory-transfers.service.js';

const FROM = 'from';
const TO = 'to';

describe('門市間調撥食材', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let stock: InventoryTransactionsService;
  let transfers: InventoryTransfersService;
  let ingredients: IngredientsService;
  let trace: IngredientTraceService;
  let report: InventoryReportService;
  let events: InventoryTransferEvent[];

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    const emitter = new EventEmitter2();
    emitter.on(INVENTORY_TRANSFER_EVENT, (event: InventoryTransferEvent) =>
      events.push(event),
    );
    const prices = new IngredientPriceHistoryService(db);
    stock = new InventoryTransactionsService(db, emitter, prices);
    transfers = new InventoryTransfersService(db, emitter, stock);
    ingredients = new IngredientsService(
      db,
      stock,
      prices,
      {} as ImageStorageService,
    );
    trace = new IngredientTraceService(db);
    report = new InventoryReportService(db);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    events = [];
    await client.exec(
      'truncate inventory_transfer, ingredient, supplier, organization, "user" cascade',
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('${FROM}', '一店', 'one', now(), 'TW', '桃園市', '大園區', '一路'),
         ('${TO}', '二店', 'two', now(), 'TW', '桃園市', '大園區', '二路'),
         ('closed', '停業店', 'closed', now(), 'TW', '桃園市', '大園區', '三路');
       update organization set closed_at = now() where id = 'closed';
       insert into "user" (id, name, first_name, email, lang) values
         ('sender', '調出人', 'S', 'sender@example.com', 'zh-TW'),
         ('receiver', '點收人', 'R', 'receiver@example.com', 'zh-TW');
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('milk', '${FROM}', '{"zh-TW":"牛奶"}', 'MLT', 100, 1, 'LTR'),
         ('beans', '${FROM}', '{"zh-TW":"咖啡豆"}', 'GRM', null, null, null),
         ('milk-2', '${TO}', '{"zh-TW":"牛奶"}', 'MLT', 999, 1, 'LTR'),
         ('beans-2', '${TO}', '{"zh-TW":"咖啡豆"}', 'GRM', null, null, null);`,
    );
  });

  const stockUp = async (
    quantity: string,
    expiresOn: string,
    supplierLotNumber: string,
    price?: string,
  ) => {
    if (price)
      await client.query(`update ingredient set price = $1 where id = 'milk'`, [
        price,
      ]);
    await stock.receive(
      FROM,
      {
        items: [
          { expiresOn, ingredientId: 'milk', quantity, supplierLotNumber },
        ],
      },
      null,
    );
  };

  const lots = async (ingredientId: string) =>
    (
      await client.query<Record<string, unknown>>(
        `select l.remaining, l.unit_cost, l.expires_on::text, l.held_quantity, t.supplier_lot_number as lot
         from inventory_lot l left join inventory_transaction t on t.id = l.transaction_id
         where l.ingredient_id = $1 order by l.expires_on, l.created_at`,
        [ingredientId],
      )
    ).rows;

  const level = async (ingredientId: string) =>
    (
      await client.query<{ inventory_level: string }>(
        'select inventory_level from ingredient where id = $1',
        [ingredientId],
      )
    ).rows[0].inventory_level;

  const reasons = async (ingredientId: string) =>
    (await stock.findAll(ingredientId, { limit: 50 })).data
      .map(({ quantity, reason }) => [reason, Number(quantity)])
      .reverse();

  const send = (quantity: string, lotId?: string, key: string | null = null) =>
    transfers.send(
      FROM,
      {
        items: [{ ingredientId: 'milk', lotId, quantity }],
        toOrganizationId: TO,
      },
      key,
      true,
      'sender',
    );

  const receive = (
    transfer: { id: string; items: { id: string }[] },
    item: Partial<ReceiveInventoryTransferDto['items'][number]>,
  ) =>
    transfers.receive(
      TO,
      transfer.id,
      {
        items: [
          {
            id: transfer.items[0].id,
            ingredientId: 'milk-2',
            receivedQuantity: '0',
            ...item,
          },
        ],
      },
      true,
      'receiver',
    );

  it('調出時扣庫存，點收後沿用每一批的到期日、供應商批號與進價', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    await stockUp('1000', '2027-02-10', 'B2', '200');

    const sent = await send('1500');

    expect(await level('milk')).toBe('500.000');
    expect(await level('milk-2')).toBe('0.000');
    expect(sent).toMatchObject({
      direction: 'out',
      items: [
        {
          cost: '200.00',
          lots: [
            { quantity: '1000.000', supplierLotNumber: 'A1' },
            { quantity: '500.000', supplierLotNumber: 'B2' },
          ],
        },
      ],
      sentByEmail: 'sender@example.com',
      shortfalls: [],
      status: 'inTransit',
      storeName: '二店',
      totalCost: '200.00',
    });

    const incoming = await transfers.findOne(TO, sent.id, true);
    expect(incoming).toMatchObject({
      direction: 'in',
      items: [{ ingredientId: null, suggestedIngredient: { id: 'milk-2' } }],
      storeName: '一店',
    });
    expect(incoming.sentByEmail).toBeUndefined();

    const received = await receive(sent, { receivedQuantity: '1500' });

    expect(received).toMatchObject({
      status: 'received',
      totalCost: '200.00',
    });
    expect(await level('milk-2')).toBe('1500.000');
    expect(await lots('milk-2')).toEqual([
      {
        expires_on: '2027-01-10',
        held_quantity: null,
        lot: 'A1',
        remaining: '1000.000',
        unit_cost: '0.100000',
      },
      {
        expires_on: '2027-02-10',
        held_quantity: null,
        lot: 'B2',
        remaining: '500.000',
        unit_cost: '0.200000',
      },
    ]);
    expect(await reasons('milk')).toEqual([
      ['receive', 1000],
      ['receive', 1000],
      ['transferOut', -1500],
    ]);
    expect((await reasons('milk-2')).toSorted()).toEqual([
      ['transferIn', 1000],
      ['transferIn', 500],
    ]);
    expect(events).toEqual([
      { kind: 'sent', organizationId: TO, transferId: sent.id },
    ]);
  });

  it('可以指定調出哪一批，超過那批剩下的量就擋下', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    await stockUp('1000', '2027-02-10', 'B2');
    const later = (await stock.findLots('milk', true)).find(
      ({ supplierLotNumber }) => supplierLotNumber === 'B2',
    )!;

    await expect(send('1500', later.id)).rejects.toMatchObject({
      response: { code: 'transferLotInsufficient' },
    });
    expect(await level('milk')).toBe('2000.000');

    await send('800', later.id);
    expect(await lots('milk')).toMatchObject([
      { lot: 'A1', remaining: '1000.000' },
      { lot: 'B2', remaining: '200.000' },
    ]);
  });

  it('沒送出的差額退回調出門市原本的批次', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    await stockUp('1000', '2027-02-10', 'B2', '200');
    const sent = await send('1500');

    await receive(sent, {
      receivedQuantity: '1200',
      shortageReason: 'notSent',
    });

    expect(await lots('milk')).toMatchObject([
      { lot: 'A1', remaining: '0.000' },
      { lot: 'B2', remaining: '800.000' },
    ]);
    expect(await level('milk')).toBe('800.000');
    expect(await reasons('milk')).toEqual([
      ['receive', 1000],
      ['receive', 1000],
      ['transferOut', -1500],
      ['transferReturn', 300],
    ]);
    expect(await transfers.findOne(FROM, sent.id, true)).toMatchObject({
      items: [
        {
          cost: '140.00',
          receivedQuantity: '1200.000',
          shortageReason: 'notSent',
        },
      ],
    });
    expect(events.at(-1)).toEqual({
      kind: 'short',
      organizationId: FROM,
      transferId: sent.id,
    });
  });

  it('途中損壞記為調出門市的報廢，庫存報表兩邊都對得上', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const sent = await send('600');
    await receive(sent, { receivedQuantity: '400', shortageReason: 'damaged' });

    expect(await level('milk')).toBe('400.000');
    expect(await reasons('milk')).toEqual([
      ['receive', 1000],
      ['transferOut', -600],
      ['transferReturn', 200],
      ['waste', -200],
    ]);

    const range = {
      since: new Date(Date.now() - 86_400_000).toISOString(),
      until: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const rowOf = async (organizationId: string, id: string) =>
      (await report.getInventoryReport(organizationId, range)).rows.find(
        ({ ingredientId }) => ingredientId === id,
      );
    expect(await rowOf(FROM, 'milk')).toMatchObject({
      actualConsumption: '0.000',
      adjusted: '0.000',
      closing: '400.000',
      opening: '0.000',
      received: '1000.000',
      transferredIn: '0.000',
      transferredOut: '400.000',
      wasted: '200.000',
      wastedCost: '20.00',
    });
    expect(await rowOf(TO, 'milk-2')).toMatchObject({
      actualConsumption: '0.000',
      closing: '400.000',
      transferredIn: '400.000',
      transferredOut: '0.000',
      variance: '0.000',
    });
  });

  it('帳上不夠也能調出並回報差額，那部分沒有批次、以報價計成本', async () => {
    await stockUp('100', '2027-01-10', 'A1');
    const sent = await send('300');

    expect(sent.shortfalls).toMatchObject([
      { id: 'milk', shortfall: '200.000' },
    ]);
    expect(await level('milk')).toBe('-200.000');

    await receive(sent, { receivedQuantity: '250', shortageReason: 'notSent' });

    expect(await level('milk')).toBe('-150.000');
    expect(await lots('milk-2')).toMatchObject([
      { expires_on: '2027-01-10', lot: 'A1', remaining: '100.000' },
      {
        expires_on: null,
        lot: null,
        remaining: '150.000',
        unit_cost: '0.100000',
      },
    ]);
  });

  it('取消後退回原批次，之後不能點收', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const sent = await send('600');

    await expect(
      transfers.cancel(TO, sent.id, true, 'receiver'),
    ).rejects.toMatchObject({ response: { code: 'transferNotFound' } });
    await transfers.cancel(FROM, sent.id, true, 'sender');

    expect(await lots('milk')).toMatchObject([{ remaining: '1000.000' }]);
    await expect(
      receive(sent, { receivedQuantity: '600' }),
    ).rejects.toMatchObject({ response: { code: 'transferNotInTransit' } });
    expect(await level('milk-2')).toBe('0.000');
  });

  it('路上被停用的批次，點收後一併停用，退回的量也停用', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const sent = await send('600');
    const [lot] = await stock.findLots('milk', true);
    await stock.holdLot('milk', lot.id, { reason: '異味' }, 'sender');

    expect(events.at(-1)).toMatchObject({ kind: 'held', organizationId: TO });

    await receive(sent, { receivedQuantity: '500', shortageReason: 'notSent' });

    expect(await level('milk-2')).toBe('0.000');
    expect(await lots('milk-2')).toMatchObject([
      { held_quantity: '500.000', remaining: '0.000' },
    ]);
    expect(await level('milk')).toBe('0.000');
    expect(await lots('milk')).toMatchObject([
      { held_quantity: '500.000', remaining: '0.000' },
    ]);
  });

  it('從批次查得到調撥到哪間門市，對方看得到來源', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const sent = await send('600');
    await receive(sent, { receivedQuantity: '500', shortageReason: 'damaged' });
    const [lot] = await stock.findLots('milk', true);

    expect((await trace.traceLot(FROM, lot.id)).transfers).toMatchObject([
      { organizationName: '二店', quantity: '500.000', status: 'received' },
    ]);
    expect(await stock.findLots('milk-2', true)).toMatchObject([
      { supplierLotNumber: 'A1', transferId: sent.id, transferredFrom: '一店' },
    ]);
    expect((await stock.findAll('milk-2', {})).data).toMatchObject([
      { reason: 'transferIn', transferId: sent.id },
    ]);
    expect(
      (
        await trace.findLotEntries(
          { quickFilterValue: 'A1' },
          { canReadPurchasing: true },
        )
      ).data.map(({ organizationName, transferredFrom }) => [
        organizationName,
        transferredFrom,
      ]),
    ).toEqual([
      ['二店', '一店'],
      ['一店', null],
    ]);
  });

  it('點收時檢查品項、數量、原因、單位與食材所屬門市', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const sent = await send('600');

    for (const [item, code] of [
      [{ receivedQuantity: '601' }, 'transferQuantityExceeded'],
      [{ receivedQuantity: '500' }, 'transferShortageReasonRequired'],
      [{ id: 'other', receivedQuantity: '600' }, 'transferItemsIncomplete'],
      [
        { ingredientId: undefined, receivedQuantity: '600' },
        'transferIngredientRequired',
      ],
      [
        { ingredientId: 'beans-2', receivedQuantity: '600' },
        'transferUnitMismatch',
      ],
      [{ ingredientId: 'milk', receivedQuantity: '600' }, 'ingredientNotFound'],
    ] as const)
      await expect(receive(sent, item)).rejects.toMatchObject({
        response: { code },
      });

    await receive(sent, {
      ingredientId: undefined,
      receivedQuantity: '0',
      shortageReason: 'notSent',
    });
    expect(await level('milk')).toBe('1000.000');
  });

  it('擋下調給自己、停業門市與不限量的食材', async () => {
    const sendTo = (toOrganizationId: string, ingredientId = 'milk') =>
      transfers.send(
        FROM,
        { items: [{ ingredientId, quantity: '1' }], toOrganizationId },
        null,
        true,
        'sender',
      );
    await client.exec(
      `update ingredient set unlimited_stock = true where id = 'beans'`,
    );

    await expect(sendTo(FROM)).rejects.toMatchObject({
      response: { code: 'transferSameStore' },
    });
    await expect(sendTo('closed')).rejects.toMatchObject({
      response: { code: 'transferStoreUnavailable' },
    });
    await expect(sendTo(TO, 'beans')).rejects.toMatchObject({
      response: { code: 'unlimitedStockTransfer' },
    });
    await expect(sendTo(TO, 'milk-2')).rejects.toMatchObject({
      response: { code: 'ingredientNotFound' },
    });
    expect(await transfers.findStores(FROM)).toEqual([
      { id: TO, name: '二店' },
    ]);
  });

  it('同一把鍵重送只扣一次庫存，內容不同時擋下', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const first = await send('600', undefined, 'key');
    const second = await send('600', undefined, 'key');

    expect(second.id).toBe(first.id);
    expect(await level('milk')).toBe('400.000');
    await expect(send('500', undefined, 'key')).rejects.toMatchObject({
      response: { code: 'transferIdempotencyConflict' },
    });
  });

  it('還沒點收前不能刪除食材，點收後刪除仍保留調撥單內容', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    const sent = await send('600');

    const inTransit = { response: { code: 'ingredientInTransit' } };
    await expect(ingredients.remove('milk')).rejects.toMatchObject(inTransit);
    await expect(ingredients.removeMany(FROM, ['milk'])).rejects.toMatchObject(
      inTransit,
    );

    await receive(sent, { receivedQuantity: '600' });
    await ingredients.remove('milk');
    expect(await transfers.findOne(FROM, sent.id, true)).toMatchObject({
      items: [{ ingredientId: null, ingredientName: { 'zh-TW': '牛奶' } }],
      totalCost: '60.00',
    });
  });

  it('列表只列自己門市的調撥單，沒有採購權限時看不到成本', async () => {
    await stockUp('1000', '2027-01-10', 'A1');
    await send('600');

    expect(await transfers.findAll(TO, {}, true)).toMatchObject({
      awaitingReceipt: 1,
      data: [
        {
          direction: 'in',
          itemCount: 1,
          storeName: '一店',
          totalCost: '60.00',
        },
      ],
      total: 1,
    });
    const [row] = (
      await transfers.findAll(
        FROM,
        { filterField: 'direction', filterOperator: 'is', filterValue: 'out' },
        false,
      )
    ).data;
    expect(row).toMatchObject({ direction: 'out', storeName: '二店' });
    expect(row.totalCost).toBeUndefined();
    await expect(
      transfers.findAll(FROM, { sortBy: 'totalCost' }, false),
    ).rejects.toMatchObject({ status: 403 });
    expect(await transfers.findAll('closed', {}, true)).toMatchObject({
      awaitingReceipt: 0,
      total: 0,
    });
  });
});
