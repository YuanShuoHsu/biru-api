import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { ingredient, inventoryTransaction } from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { LOW_STOCK_REACHED_EVENT } from '../events/low-stock-reached.event.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import {
  INVENTORY_TRANSACTION_EXPORT_MAX_ROWS,
  InventoryTransactionsService,
} from './inventory-transactions.service.js';

const ORG = 'org';

const responseOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as BadRequestException).getResponse() as {
      code: string;
    };
  }

  throw new Error('expected a rejection');
};

describe('登記食材報廢', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let eventEmitter: EventEmitter2;
  let service: InventoryTransactionsService;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    eventEmitter = new EventEmitter2();
    service = new InventoryTransactionsService(
      db,
      eventEmitter,
      new IngredientPriceHistoryService(db),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate ingredient, organization, "user" cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values({
      id: 'milk',
      eligibleQuantity: '1',
      eligibleQuantityUnitCode: 'LTR',
      inventoryLevel: '2000',
      lowStockThreshold: '1600',
      name: { 'zh-TW': '牛奶' },
      organizationId: ORG,
      price: '100',
      unitCode: 'MLT',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const levelOf = async () => {
    const [row] = await db
      .select({ inventoryLevel: ingredient.inventoryLevel })
      .from(ingredient)
      .where(eq(ingredient.id, 'milk'));

    return Number(row.inventoryLevel);
  };

  it('沒收到回應再送一次同一筆報廢，只扣一次庫存；改過內容則拒絕', async () => {
    const dto = { quantity: '250', wasteReason: 'expired' as const };
    const submit = (body = dto, key = 'key-1') =>
      service.waste('milk', body, true, 'staff', key);

    const first = await submit();
    const [replayed] = await Promise.all([submit(), submit()]);

    expect(replayed.id).toBe(first.id);
    expect(replayed.shortfalls).toEqual(first.shortfalls);
    expect(await levelOf()).toBe(1750);
    expect((await responseOf(submit({ ...dto, quantity: '300' }))).code).toBe(
      'submissionIdempotencyConflict',
    );
    expect(await levelOf()).toBe(1750);

    await submit(dto, 'key-2');
    expect(await levelOf()).toBe(1500);
  });

  it('同一把鍵同時送出兩次，只扣一次庫存', async () => {
    const dto = { quantity: '250', wasteReason: 'expired' as const };
    const [a, b] = await Promise.all([
      service.waste('milk', dto, true, 'staff', 'key-1'),
      service.waste('milk', dto, true, 'staff', 'key-1'),
    ]);

    expect(b.id).toBe(a.id);
    expect(await levelOf()).toBe(1750);
  });

  it('登記失敗不會占用鍵，修正後可以用同一把鍵送出', async () => {
    await db.update(ingredient).set({ unlimitedStock: true });
    const dto = { quantity: '250', wasteReason: 'expired' as const };
    expect(
      (await responseOf(service.waste('milk', dto, true, 'staff', 'key-1')))
        .code,
    ).toBe('unlimitedStockWaste');

    await db.update(ingredient).set({ unlimitedStock: false });
    await service.waste(
      'milk',
      { ...dto, quantity: '100' },
      true,
      'staff',
      'key-1',
    );
    expect(await levelOf()).toBe(1900);
  });

  it('扣掉報廢量並以目前進價記一筆負向異動，帳本原因為 waste', async () => {
    const created = await service.waste('milk', {
      note: '過期',
      quantity: '250',
      wasteReason: 'expired',
    });

    expect(await levelOf()).toBe(1750);
    expect(created).toMatchObject({
      balance: '1750.000',
      ingredientId: 'milk',
      note: '過期',
      orderId: null,
      productionBatchId: null,
      quantity: '-250.000',
      reason: 'waste',
      wasteReason: 'expired',
    });
    expect(Number(created.unitCost)).toBeCloseTo(0.1);

    const { data } = await service.findAll('milk');
    expect(
      data.map(({ quantity, reason, wasteReason }) => ({
        quantity,
        reason,
        wasteReason,
      })),
    ).toEqual([
      { quantity: '-250.000', reason: 'waste', wasteReason: 'expired' },
    ]);
    expect(
      (await service.findAll('milk', { quickFilterEnums: ['reason:waste'] }))
        .total,
    ).toBe(1);
  });

  it('記下登記報廢的使用者，流水帳一併回傳', async () => {
    const created = await service.waste(
      'milk',
      { quantity: '1', wasteReason: 'spilled' },
      true,
      'staff',
    );
    const { data } = await service.findAll('milk', {});

    expect(created.createdBy).toBe('staff');
    expect(data.map(({ createdBy }) => createdBy)).toEqual(['staff']);
  });

  it('流水帳帶出操作者的名稱與信箱並可用來搜尋，帳號已刪除時為 null', async () => {
    await client.query(
      `insert into "user" (id, name, first_name, email, lang) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW')`,
    );
    await service.waste(
      'milk',
      { quantity: '1', wasteReason: 'spilled' },
      true,
      'amy',
    );
    await service.waste(
      'milk',
      { quantity: '2', wasteReason: 'spilled' },
      true,
      'deleted',
    );

    expect((await service.findAll('milk', {})).data).toMatchObject([
      { createdBy: 'deleted', createdByEmail: null, createdByName: null },
      {
        createdBy: 'amy',
        createdByEmail: 'amy@example.com',
        createdByName: 'Amy',
      },
    ]);
    expect(
      await service.findAll('milk', { quickFilterValue: 'amy@' }),
    ).toMatchObject({ data: [{ createdBy: 'amy' }], total: 1 });
  });

  it('盤點記下登記的使用者，沒有操作者的異動維持 null', async () => {
    const counted = await service.create(
      'milk',
      { inventoryLevel: '1500' },
      { createdBy: 'staff' },
    );
    const unattributed = await service.create('milk', {
      inventoryLevel: '1400',
    });

    expect(counted.createdBy).toBe('staff');
    expect(unattributed.createdBy).toBeNull();
  });

  it('流水帳可依報廢原因篩選與排序', async () => {
    await service.waste('milk', { quantity: '1', wasteReason: 'spilled' });
    await service.waste('milk', { quantity: '2', wasteReason: 'expired' });

    const filtered = await service.findAll('milk', {
      filterField: 'wasteReason',
      filterOperator: 'is',
      filterValue: 'spilled',
    });
    expect(filtered.data.map(({ quantity }) => quantity)).toEqual(['-1.000']);
    expect(filtered.total).toBe(1);

    const sorted = await service.findAll('milk', {
      sortBy: 'wasteReason',
      sortDirection: 'asc',
    });
    expect(sorted.data.map(({ wasteReason }) => wasteReason)).toEqual([
      'expired',
      'spilled',
    ]);

    expect(
      (
        await service.findAll('milk', {
          quickFilterEnums: ['wasteReason:expired'],
        })
      ).total,
    ).toBe(1);
    expect(
      (
        await service.findAll('milk', {
          filterField: 'wasteReason',
          filterOperator: 'is',
          filterValue: 'unknown',
        })
      ).total,
    ).toBe(0);
  });

  it('匯出套用列表的篩選與排序並回傳全部符合的異動，不受分頁限制', async () => {
    for (let index = 0; index < 11; index++)
      await service.waste('milk', { quantity: '1', wasteReason: 'spilled' });
    await service.waste('milk', { quantity: '2', wasteReason: 'expired' });

    expect((await service.findAll('milk')).data).toHaveLength(10);

    const spilled = await service.findAllForExport(
      'milk',
      {
        filterField: 'wasteReason',
        filterOperator: 'is',
        filterValue: 'spilled',
      },
      true,
    );
    expect(spilled).toHaveLength(11);
    expect(new Set(spilled.map(({ wasteReason }) => wasteReason))).toEqual(
      new Set(['spilled']),
    );

    const sorted = await service.findAllForExport(
      'milk',
      { sortBy: 'quantity', sortDirection: 'asc' },
      false,
    );
    expect(sorted).toHaveLength(12);
    expect(sorted[0]).toMatchObject({
      quantity: '-2.000',
      wasteReason: 'expired',
    });
    expect(sorted.every((row) => !('unitCost' in row))).toBe(true);

    await expect(
      service.findAllForExport('milk', { sortBy: 'unitCost' }, false),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
  });

  it('符合的異動超過上限時拒絕匯出，篩選到上限以內就照常匯出', async () => {
    await client.exec(
      `insert into inventory_transaction (id, ingredient_id, organization_id, quantity, note)
         select 'bulk' || n, 'milk', '${ORG}', 1, case when n = 1 then 'first' end
         from generate_series(1, ${INVENTORY_TRANSACTION_EXPORT_MAX_ROWS + 1}) as n;`,
    );

    expect(
      await responseOf(service.findAllForExport('milk', {}, true)),
    ).toMatchObject({ code: 'inventoryTransactionExportTooLarge' });
    expect(
      await service.findAllForExport(
        'milk',
        { filterField: 'note', filterOperator: 'equals', filterValue: 'first' },
        true,
      ),
    ).toHaveLength(1);
  });

  it('報廢量超過帳上庫存時照樣扣成負數並列出缺口', async () => {
    const wasted = await service.waste('milk', {
      quantity: '2500',
      wasteReason: 'spilled',
    });

    expect(wasted).toMatchObject({
      balance: '-500.000',
      shortfalls: [
        {
          id: 'milk',
          name: { 'zh-TW': '牛奶' },
          unitCode: 'MLT',
          shortfall: '500.000',
        },
      ],
    });
    expect(await levelOf()).toBe(-500);
  });

  it('帳上已是負數時缺口等於整個報廢量', async () => {
    await db
      .update(ingredient)
      .set({ inventoryLevel: '-100' })
      .where(eq(ingredient.id, 'milk'));

    const wasted = await service.waste('milk', {
      quantity: '50',
      wasteReason: 'spilled',
    });

    expect(wasted.shortfalls).toEqual([
      {
        id: 'milk',
        name: { 'zh-TW': '牛奶' },
        unitCode: 'MLT',
        shortfall: '50.000',
      },
    ]);
    expect(await levelOf()).toBe(-150);
  });

  it('不限量的食材不能報廢，以 unlimitedStockWaste 擋下且不寫入異動', async () => {
    await db
      .update(ingredient)
      .set({ unlimitedStock: true })
      .where(eq(ingredient.id, 'milk'));

    const response = await responseOf(
      service.waste('milk', { quantity: '1', wasteReason: 'expired' }),
    );

    expect(response.code).toBe('unlimitedStockWaste');
    expect(await levelOf()).toBe(2000);
    expect(await db.select().from(inventoryTransaction)).toEqual([]);
  });

  it('剛好報廢到 0 時可以登記', async () => {
    const wasted = await service.waste('milk', {
      quantity: '2000',
      wasteReason: 'damaged',
    });

    expect(await levelOf()).toBe(0);
    expect(wasted.shortfalls).toEqual([]);
  });

  it('降到低庫存門檻時送出通知', async () => {
    const emit = vi.spyOn(eventEmitter, 'emit');

    await service.waste('milk', { quantity: '500', wasteReason: 'madeWrong' });

    expect(emit).toHaveBeenCalledWith(LOW_STOCK_REACHED_EVENT, {
      organizationId: ORG,
      ingredients: [{ id: 'milk', name: { 'zh-TW': '牛奶' } }],
    });
  });

  it('找不到食材時回 ingredientNotFound', async () => {
    expect(
      (
        await responseOf(
          service.waste('missing', { quantity: '1', wasteReason: 'other' }),
        )
      ).code,
    ).toBe('ingredientNotFound');
  });

  it('沒有採購權限時不回傳進價', async () => {
    const created = await service.waste(
      'milk',
      { quantity: '1', wasteReason: 'other' },
      false,
    );

    expect(created).not.toHaveProperty('unitCost');
  });
});
