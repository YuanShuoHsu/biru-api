import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { IngredientIncidentsService } from './ingredient-incidents.service.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { IngredientTraceCsvService } from './ingredient-trace-csv.service.js';
import { IngredientTraceService } from './ingredient-trace.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';

const ORG = 'org';
const OTHER = 'other';

describe('問題食材追查', () => {
  let client: PGlite;
  let stock: InventoryTransactionsService;
  let trace: IngredientTraceService;
  let incidents: IngredientIncidentsService;
  let csv: IngredientTraceCsvService;
  let db: DrizzleDB;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    stock = new InventoryTransactionsService(
      db,
      new EventEmitter2(),
      new IngredientPriceHistoryService(db),
    );
    trace = new IngredientTraceService(db);
    incidents = new IngredientIncidentsService(db);
    csv = new IngredientTraceCsvService(
      {
        t: (key: string) => key,
      } as unknown as I18nService<I18nTranslations>,
      trace,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate "order", recipe, ingredient, menu, catalog_item, supplier, organization, "user" cascade',
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('${ORG}', '一店', 'one', now(), 'TW', '桃園市', '大園區', '一路'),
         ('${OTHER}', '二店', 'two', now(), 'TW', '桃園市', '大園區', '二路');
       insert into "user" (id, name, first_name, email, lang) values ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW');
       insert into supplier (id, organization_id, name) values ('dairy', '${ORG}', '乳品行');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into recipe (id, organization_id, name, recipe_yield_quantity, recipe_yield_unit_code)
         values ('foam-recipe', '${ORG}', '{"zh-TW":"奶蓋"}', 1, 'LTR');
       insert into ingredient (id, organization_id, name, unit_code, inventory_level, recipe_id) values
         ('milk', '${ORG}', '{"zh-TW":"牛奶"}', 'MLT', 0, null),
         ('foam', '${ORG}', '{"zh-TW":"奶蓋"}', 'MLT', 0, 'foam-recipe'),
         ('tea', '${ORG}', '{"zh-TW":"茶"}', 'MLT', 0, null),
         ('milk-2', '${OTHER}', '{"zh-TW":"牛奶"}', 'MLT', 0, null);
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}'), ('foam-tea', '{"zh-TW":"奶蓋茶"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte'), ('foam-tea', 'menu', 'foam-tea');
       insert into recipe (id, organization_id, menu_item_id, name) values
         ('latte-recipe', '${ORG}', 'latte', '{"zh-TW":"拿鐵"}'),
         ('foam-tea-recipe', '${ORG}', 'foam-tea', '{"zh-TW":"奶蓋茶"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('foam-milk', 'foam-recipe', 'milk', 500),
         ('latte-milk', 'latte-recipe', 'milk', 200),
         ('foam-tea-foam', 'foam-tea-recipe', 'foam', 50),
         ('foam-tea-tea', 'foam-tea-recipe', 'tea', 200);`,
    );
  });

  const receive = (
    quantity: string,
    supplierLotNumber: string | null = null,
    [organizationId, ingredientId] = [ORG, 'milk'],
  ) =>
    stock.receive(
      organizationId,
      {
        items: [{ ingredientId, quantity, supplierLotNumber }],
        ...(organizationId === ORG && { supplierId: 'dairy' }),
      },
      null,
    );

  const lotIdOf = async (ingredientId = 'milk', index = 0) =>
    (
      await client.query<{ id: string }>(
        'select id from inventory_lot where ingredient_id = $1 order by created_at, id',
        [ingredientId],
      )
    ).rows[index].id;

  const placeOrder = async (id: string, menuItemIds: string[]) => {
    await client.query(
      `insert into "order" (id, confirmation_number, customer, mode, order_number, payment_method, seller_id, subtotal)
       values ($1, $1, '{"name":"王小明","telephone":"0912345678"}', 'pickup', '1', 'Cash', $2, 100)`,
      [id, ORG],
    );
    for (const menuItemId of menuItemIds)
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
         values ($1, $2, $3, $3, 1, 100)`,
        [`${id}-${menuItemId}`, id, menuItemId],
      );
    await db.transaction((tx) => stock.consume(id, tx));
  };

  const orderIds = async (lotId: string, scope?: 'allocated' | 'period') =>
    (await trace.traceLot(ORG, lotId, { scope })).data
      .map(({ id }) => id)
      .sort();

  it('列出扣到這批的訂單與可能用到的品項，不含扣到別批的', async () => {
    await receive('200', 'A1');
    await receive('1000', 'B2');
    await placeOrder('o1', ['latte', 'foam-tea']);
    await placeOrder('o2', ['latte']);

    const result = await trace.traceLot(ORG, await lotIdOf());

    expect(result.total).toBe(1);
    expect(result.data).toMatchObject([
      {
        id: 'o1',
        allocations: [{ ingredientId: 'milk', quantity: '200.000' }],
        items: [{ id: 'o1-latte', name: 'latte', orderQuantity: 1 }],
      },
    ]);
    expect(result.lots).toMatchObject([
      { derived: false, supplierLotNumber: 'A1', supplierName: '乳品行' },
    ]);
  });

  it('同一個供應商批號分兩次進貨時一起追查', async () => {
    await receive('200', 'A1');
    await receive('200', 'a1');
    await placeOrder('o1', ['latte']);
    await placeOrder('o2', ['latte']);

    expect(await orderIds(await lotIdOf())).toEqual(['o1', 'o2']);
  });

  it('自製食材往下查到用到它的訂單', async () => {
    await receive('1000', 'A1');
    await stock.produceBatch(ORG, 'foam', { quantity: '1000' });
    await placeOrder('o1', ['foam-tea', 'latte']);

    const result = await trace.traceLot(ORG, await lotIdOf());

    expect(result.lots.map((lot) => [lot.ingredientId, lot.derived])).toEqual([
      ['milk', false],
      ['foam', true],
    ]);
    expect(result.data[0].items.map(({ name }) => name).sort()).toEqual([
      'foam-tea',
      'latte',
    ]);
    expect(await orderIds(await lotIdOf('foam'))).toEqual(['o1']);
  });

  it('取消而退回扣量的訂單不列入', async () => {
    await receive('1000');
    await placeOrder('o1', ['latte']);
    await placeOrder('o2', ['latte']);
    await db.transaction((tx) => stock.restoreAll('o1', tx));

    expect(await orderIds(await lotIdOf())).toEqual(['o2']);
    expect(await orderIds(await lotIdOf(), 'period')).toEqual(['o2']);
    expect((await trace.traceOrder(ORG, 'o1', true)).lots).toEqual([]);
  });

  it('放寬到同一段期間時也列出扣到別批的訂單，停用之後的不列', async () => {
    await receive('200', 'A1');
    await receive('200', 'B2');
    await receive('1000', 'C3');
    await placeOrder('o1', ['latte']);
    await placeOrder('o2', ['latte']);
    const second = await lotIdOf('milk', 1);
    const third = await lotIdOf('milk', 2);
    await stock.holdLot('milk', third, { reason: '異味' }, 'staff');
    await placeOrder('o3', ['latte']);

    expect(await orderIds(second)).toEqual(['o2']);
    expect(await orderIds(third)).toEqual([]);
    const period = await trace.traceLot(ORG, third, { scope: 'period' });
    expect(period.data.map(({ id }) => id).sort()).toEqual(['o1', 'o2']);
    expect(period.data[0].allocations).toEqual([]);
  });

  it('分頁回傳訂單，總數不受分頁影響', async () => {
    await receive('1000');
    for (const id of ['o1', 'o2', 'o3']) await placeOrder(id, ['latte']);

    const page = await trace.traceLot(ORG, await lotIdOf(), {
      limit: 2,
      offset: 2,
    });

    expect(page.data).toHaveLength(1);
    expect(page.total).toBe(3);
  });

  it('不計庫存的食材標示查不到訂單，含用到它的自製食材', async () => {
    await receive('1000');
    await client.exec(
      `update ingredient set unlimited_stock = true where id in ('milk', 'foam')`,
    );

    const { untrackedIngredients } = await trace.traceLot(ORG, await lotIdOf());

    expect(untrackedIngredients).toMatchObject([
      { id: 'foam', reason: 'unlimitedStock' },
      { id: 'milk', reason: 'unlimitedStock' },
    ]);
  });

  it('從訂單查到批次，含自製食材的原料批次，並標示對不到批次的食材', async () => {
    await receive('700', 'A1');
    await stock.produceBatch(ORG, 'foam', { quantity: '1000' });
    await placeOrder('o1', ['latte', 'foam-tea']);

    const { lots, untrackedIngredients } = await trace.traceOrder(
      ORG,
      'o1',
      false,
    );

    const foamLot = await lotIdOf('foam');
    const milkLot = await lotIdOf();
    expect(
      lots.map(({ id, orderItemIds, usedInLotId, usedQuantity }) => ({
        id,
        orderItemIds,
        usedInLotId,
        usedQuantity,
      })),
    ).toEqual([
      {
        id: milkLot,
        orderItemIds: ['o1-latte'],
        usedInLotId: null,
        usedQuantity: '200.000',
      },
      {
        id: foamLot,
        orderItemIds: ['o1-foam-tea'],
        usedInLotId: null,
        usedQuantity: '50.000',
      },
      {
        id: milkLot,
        orderItemIds: ['o1-foam-tea'],
        usedInLotId: foamLot,
        usedQuantity: null,
      },
    ]);
    expect(lots[0]).not.toHaveProperty('supplierName');
    expect(untrackedIngredients).toMatchObject([
      { id: 'tea', reason: 'oversold' },
    ]);
  });

  it('門市只查得到自己的批次與訂單', async () => {
    await receive('1000', 'A1');
    await receive('1000', 'A1', [OTHER, 'milk-2']);
    await placeOrder('o1', ['latte']);
    const lotId = await lotIdOf();

    await expect(trace.traceLot(OTHER, lotId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(trace.traceOrder(OTHER, 'o1', true)).rejects.toMatchObject({
      status: 404,
    });
    const own = await trace.findLotEntries(
      { quickFilterValue: 'a1' },
      { canReadPurchasing: false, organizationId: ORG },
    );
    expect(own.data.map(({ organizationId }) => organizationId)).toEqual([ORG]);
    expect(own.data[0]).not.toHaveProperty('supplierName');
  });

  it('平台管理員依供應商批號查到每間門市的批次，含已用完的', async () => {
    await receive('200', 'A1');
    await placeOrder('o1', ['latte']);
    await receive('1000', 'A1', [OTHER, 'milk-2']);
    await receive('1000', 'B2');

    const { data, total } = await trace.findLotEntries(
      { quickFilterValue: 'a1' },
      { canReadPurchasing: true },
    );

    expect(total).toBe(2);
    expect(
      data
        .map(({ organizationSlug, remaining }) => [
          organizationSlug,
          Number(remaining),
        ])
        .sort(),
    ).toEqual([
      ['one', 0],
      ['two', 1000],
    ]);
  });

  it('進貨全部補足先前不足的庫存時仍列出批號，但沒有批次可追查', async () => {
    await placeOrder('o1', ['latte']);
    await receive('200', 'A1');

    const { data } = await trace.findLotEntries(
      { quickFilterValue: 'A1' },
      { canReadPurchasing: true, organizationId: ORG },
    );

    expect(data).toMatchObject([{ lotId: null, supplierLotNumber: 'A1' }]);
  });

  it('CSV 標示是推算並且不含顧客個資', async () => {
    await receive('200', 'A1');
    await receive('1000', 'B2');
    await placeOrder('o1', ['latte']);
    await placeOrder('o2', ['latte']);

    const text = await csv.orders(ORG, await lotIdOf('milk', 1), 'period');

    expect(text).toContain('common.reports.lotTraceBases.allocated');
    expect(text).toContain('common.reports.lotTraceBases.period');
    expect(text).toContain('B2');
    expect(text).not.toContain('王小明');
    expect(text).not.toContain('0912345678');
  });

  describe('處理紀錄', () => {
    const discoveredAt = new Date('2026-12-29T02:00:00Z');

    it('建立、填寫處理方式並結案，再重新開啟', async () => {
      await receive('1000', 'A1');
      const lotId = await lotIdOf();
      const created = await incidents.create(
        ORG,
        { discoveredAt, lotId, reason: '供應商通知回收' },
        'staff',
      );
      expect(created).toMatchObject({
        createdByEmail: 'staff@example.com',
        discoveredAt,
        ingredientId: 'milk',
        ingredientName: { 'zh-TW': '牛奶' },
        resolvedAt: null,
        supplierLotNumber: 'A1',
      });

      await expect(
        incidents.update(ORG, created.id, { resolved: true }, 'staff'),
      ).rejects.toMatchObject({ status: 400 });
      const resolved = await incidents.update(
        ORG,
        created.id,
        { action: '全部報廢', resolved: true },
        'staff',
      );
      expect(resolved.resolvedAt).toBeInstanceOf(Date);
      expect(resolved.resolvedByName).toBe('Staff');
      expect(
        await incidents.update(ORG, created.id, { resolved: false }, 'staff'),
      ).toMatchObject({ action: '全部報廢', resolvedAt: null });
      expect((await incidents.findAll(ORG, { lotId })).total).toBe(1);
      expect((await incidents.findAll(OTHER)).total).toBe(0);
    });

    it('食材刪除後仍保留名稱與批號', async () => {
      await receive('1000', 'A1');
      await incidents.create(
        ORG,
        { discoveredAt, lotId: await lotIdOf(), reason: '異味' },
        'staff',
      );
      await client.exec(
        `delete from recipe_ingredient where ingredient_id = 'milk'; delete from ingredient where id = 'milk'`,
      );

      expect((await incidents.findAll(ORG)).data).toMatchObject([
        {
          ingredientId: null,
          ingredientName: { 'zh-TW': '牛奶' },
          lotId: null,
          supplierLotNumber: 'A1',
        },
      ]);
    });

    it('拒絕沒有對象、或對象屬於別間門市的紀錄', async () => {
      await receive('1000', 'A1');
      await placeOrder('o1', ['latte']);
      const lotId = await lotIdOf();
      const base = { discoveredAt, reason: '異味' };

      await expect(incidents.create(ORG, base, 'staff')).rejects.toMatchObject({
        status: 400,
      });
      await expect(
        incidents.create(OTHER, { ...base, lotId }, 'staff'),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        incidents.create(OTHER, { ...base, orderId: 'o1' }, 'staff'),
      ).rejects.toMatchObject({ status: 404 });
      expect(
        await incidents.create(ORG, { ...base, orderId: 'o1' }, 'staff'),
      ).toMatchObject({ confirmationNumber: 'o1', orderId: 'o1' });
    });
  });
});
