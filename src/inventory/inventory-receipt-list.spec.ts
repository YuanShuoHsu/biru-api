import { HttpException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { InventoryTransactionsService } from './inventory-transactions.service.js';

const ORG = 'org';
const OTHER_ORG = 'other';

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return ((error as HttpException).getResponse() as { code: string }).code;
  }

  throw new Error('expected a rejection');
};

describe('進貨單列表、明細與預帶建議', () => {
  let client: PGlite;
  let service: InventoryTransactionsService;
  let farmReceipt: string;
  let dairyReceipt: string;
  let otherReceipt: string;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    service = new InventoryTransactionsService(
      pglite as unknown as DrizzleDB,
      new EventEmitter2(),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate "user", organization cascade');
    for (const id of [ORG, OTHER_ORG])
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${id}', '${id}', '${id}', now(), 'TW', '桃園市', '大園區', '中正東路一段');
         insert into supplier (id, organization_id, name) values ('${id}-farm', '${id}', '牧場'), ('${id}-dairy', '${id}', '乳品行');`,
      );
    await client.exec(
      `insert into recipe (id, organization_id, name, recipe_yield_quantity, recipe_yield_unit_code) values ('syrup-recipe', '${ORG}', '{"zh-TW":"syrup"}', 1000, 'MLT');
       insert into ingredient (id, organization_id, name, unit_code, inventory_level, low_stock_threshold, unlimited_stock, eligible_quantity, eligible_quantity_unit_code, price, supplier_id, recipe_id, sort_order) values
         ('milk', '${ORG}', '{"zh-TW":"milk"}', 'MLT', 100, 5000, false, 2, 'LTR', 200, '${ORG}-farm', null, 1),
         ('butter', '${ORG}', '{"zh-TW":"butter"}', 'GRM', 0, 100, false, null, null, null, '${ORG}-farm', null, 0),
         ('cream', '${ORG}', '{"zh-TW":"cream"}', 'MLT', 1000, 500, false, null, null, null, '${ORG}-dairy', null, 0),
         ('ice', '${ORG}', '{"zh-TW":"ice"}', 'GRM', 0, 10, true, null, null, null, '${ORG}-farm', null, 0),
         ('syrup', '${ORG}', '{"zh-TW":"syrup"}', 'MLT', 0, 10, false, null, null, null, '${ORG}-farm', 'syrup-recipe', 0),
         ('other-milk', '${OTHER_ORG}', '{"zh-TW":"milk"}', 'MLT', 0, 500, false, 2, 'LTR', 200, '${OTHER_ORG}-farm', null, 0);`,
    );

    ({ id: farmReceipt } = await service.receive(
      ORG,
      {
        supplierId: `${ORG}-farm`,
        receivedAt: '2026-11-10T08:00:00+08:00',
        note: '早班到貨',
        items: [{ ingredientId: 'milk', packages: '1' }],
      },
      null,
    ));
    ({ id: dairyReceipt } = await service.receive(
      ORG,
      {
        supplierId: `${ORG}-dairy`,
        receivedAt: '2026-11-20T08:00:00+08:00',
        items: [
          { ingredientId: 'cream', quantity: '100' },
          { ingredientId: 'milk', quantity: '10' },
        ],
      },
      null,
    ));
    ({ id: otherReceipt } = await service.receive(
      OTHER_ORG,
      {
        supplierId: `${OTHER_ORG}-farm`,
        receivedAt: '2026-11-15T08:00:00+08:00',
        items: [{ ingredientId: 'other-milk', packages: '1' }],
      },
      null,
    ));
  });

  it('依到貨時間新到舊列出本門市的進貨單，附供應商、品項數與進價合計', async () => {
    const { data, total } = await service.findAllReceipts(ORG);

    expect(total).toBe(2);
    expect(data).toEqual([
      expect.objectContaining({
        id: dairyReceipt,
        itemCount: 2,
        supplierId: `${ORG}-dairy`,
        supplierName: '乳品行',
        totalCost: null,
      }),
      expect.objectContaining({
        id: farmReceipt,
        itemCount: 1,
        note: '早班到貨',
        supplierId: `${ORG}-farm`,
        supplierName: '牧場',
        totalCost: '200.00',
      }),
    ]);
  });

  it.each([
    [{ supplierId: `${ORG}-farm` }, () => [farmReceipt]],
    [{ supplierId: `${OTHER_ORG}-farm` }, () => []],
    [{ since: '2026-11-15T00:00:00+08:00' }, () => [dairyReceipt]],
    [{ until: '2026-11-20T08:00:00+08:00' }, () => [farmReceipt]],
    [
      {
        filterField: 'supplierName' as const,
        filterOperator: 'equals' as const,
        filterValue: '乳品行',
      },
      () => [dairyReceipt],
    ],
    [{ quickFilterValue: '早班' }, () => [farmReceipt]],
    [
      { sortBy: 'itemCount' as const, sortDirection: 'asc' as const },
      () => [farmReceipt, dairyReceipt],
    ],
  ])('篩選與排序 %o', async (query, expected) => {
    const { data, total } = await service.findAllReceipts(ORG, query);

    expect(data.map(({ id }) => id)).toEqual(expected());
    expect(total).toBe(expected().length);
  });

  it('沒有採購權限時拿掉供應商與成本，也不能用它們篩選或排序', async () => {
    const { data } = await service.findAllReceipts(ORG, {}, false);

    for (const row of data) {
      expect(row.supplierId).toBeUndefined();
      expect(row.supplierName).toBeUndefined();
      expect(row.totalCost).toBeUndefined();
    }

    for (const query of [
      { supplierId: `${ORG}-farm` },
      { sortBy: 'supplierName' as const },
      { sortBy: 'totalCost' as const },
      {
        filterField: 'supplierName' as const,
        filterOperator: 'equals' as const,
        filterValue: '牧場',
      },
      {
        filterField: 'totalCost' as const,
        filterOperator: '>' as const,
        filterValue: '0',
      },
    ])
      expect(await codeOf(service.findAllReceipts(ORG, query, false))).toBe(
        'forbidden',
      );

    expect(
      (await service.findAllReceipts(ORG, { quickFilterValue: '牧場' }, false))
        .total,
    ).toBe(0);
  });

  it('明細列出進貨單的每一項；沒有採購權限時拿掉供應商與進價', async () => {
    const receipt = await service.findReceipt(ORG, dairyReceipt, true);

    expect(receipt).toMatchObject({
      id: dairyReceipt,
      supplierId: `${ORG}-dairy`,
      supplierName: '乳品行',
    });
    expect(receipt.inventoryTransactions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ingredientId: 'cream',
          ingredientName: { 'zh-TW': 'cream' },
          unitCode: 'MLT',
        }),
        expect.objectContaining({
          ingredientId: 'milk',
          ingredientName: { 'zh-TW': 'milk' },
          unitCode: 'MLT',
        }),
      ]),
    );

    const restricted = await service.findReceipt(ORG, dairyReceipt, false);

    expect(restricted.supplierId).toBeUndefined();
    expect(restricted.supplierName).toBeUndefined();
    for (const row of restricted.inventoryTransactions)
      expect(row).not.toHaveProperty('unitCost');
  });

  it('看不到其他門市的進貨單', async () => {
    expect(await codeOf(service.findReceipt(ORG, otherReceipt, true))).toBe(
      'receiptNotFound',
    );
    expect(
      (await service.findAllReceipts(OTHER_ORG)).data.map(({ id }) => id),
    ).toEqual([otherReceipt]);
  });

  it('預帶建議只列出該供應商底下低於安全庫存、可進貨的食材', async () => {
    expect(await service.findReceiptSuggestions(ORG, `${ORG}-farm`)).toEqual([
      expect.objectContaining({ id: 'butter', packageBaseQuantity: null }),
      expect.objectContaining({
        id: 'milk',
        inventoryLevel: '2110.000',
        packageBaseQuantity: 2000,
        unitPrice: 0.1,
      }),
    ]);
    expect(
      await service.findReceiptSuggestions(ORG, `${OTHER_ORG}-farm`),
    ).toEqual([]);
  });
});
