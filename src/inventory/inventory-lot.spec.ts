import { readFileSync } from 'fs';

import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { ingredient } from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { IngredientsService } from './ingredients.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { unitPriceSql } from './pricing.js';

const ORG = 'org';

describe('食材庫存批次與先到期先出', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: InventoryTransactionsService;
  let ingredients: IngredientsService;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new InventoryTransactionsService(
      db,
      new EventEmitter2(),
      new IngredientPriceHistoryService(db),
    );
    ingredients = new IngredientsService(
      db,
      service,
      new IngredientPriceHistoryService(db),
      new FakeImageStorageService(),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate "order", recipe, ingredient, menu, organization, "user" cascade',
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${ORG}', 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into ingredient (id, organization_id, name, unit_code, inventory_level, price, eligible_quantity, eligible_quantity_unit_code)
         values ('milk', '${ORG}', '{"zh-TW":"牛奶"}', 'MLT', 0, 100, 1, 'LTR');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
       insert into recipe (id, organization_id, menu_item_id, name) values ('latte-recipe', '${ORG}', 'latte', '{"zh-TW":"拿鐵"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('latte-milk', 'latte-recipe', 'milk', '200');`,
    );
  });

  const receive = (quantity: string) =>
    service.receive(ORG, { items: [{ ingredientId: 'milk', quantity }] }, null);

  const lots = async (ingredientId = 'milk') =>
    (
      await client.query<{
        id: string;
        quantity: string;
        remaining: string;
        unit_cost: string | null;
        production_batch_id: string | null;
        receipt_id: string | null;
        transaction_id: string | null;
      }>(
        `select id, quantity, remaining, unit_cost, production_batch_id, receipt_id, transaction_id
         from inventory_lot where ingredient_id = $1 order by created_at, id`,
        [ingredientId],
      )
    ).rows;

  const addFoam = () =>
    client.exec(
      `insert into recipe (id, organization_id, name, recipe_yield_quantity, recipe_yield_unit_code)
         values ('foam-recipe', '${ORG}', '{"zh-TW":"奶泡"}', 1, 'LTR');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity)
         values ('foam-milk', 'foam-recipe', 'milk', '500');
       insert into ingredient (id, organization_id, name, unit_code, inventory_level, recipe_id)
         values ('foam', '${ORG}', '{"zh-TW":"奶泡"}', 'MLT', 0, 'foam-recipe');`,
    );

  const allocations = async () =>
    (
      await client.query<{ lot_id: string; quantity: string }>(
        `select a.lot_id, a.quantity from inventory_lot_allocation a
         join inventory_transaction t on t.id = a.transaction_id
         order by t.created_at, a.created_at, a.quantity desc`,
      )
    ).rows;

  const expectInvariant = async () => {
    const {
      rows: [row],
    } = await client.query<{ level: string; remaining: string }>(
      `select i.inventory_level as level,
         coalesce((select sum(remaining) from inventory_lot l where l.ingredient_id = i.id), 0) as remaining
       from ingredient i where i.id = 'milk'`,
    );
    expect(Number(row.remaining)).toBe(Math.max(0, Number(row.level)));
  };

  const placeOrder = async (id: string, quantity: number) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', '1', 'Cash', $2, 100)`,
      [id, ORG],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price)
       values ($1, $2, 'latte', 'latte', $3, 100)`,
      [`${id}-0`, id, quantity],
    );
    await db.transaction((tx) => service.consume(id, tx));
  };

  it('進貨建立一批，帶進貨單、來源異動與進價', async () => {
    const receipt = await receive('1000');

    const [lot] = await lots();
    expect(lot).toMatchObject({
      quantity: '1000.000',
      remaining: '1000.000',
      unit_cost: '0.100000',
      receipt_id: receipt.id,
    });
    expect(lot.transaction_id).not.toBeNull();
    await expectInvariant();
  });

  it('扣量先扣較早到期的批次，每扣一批記一筆分配', async () => {
    await receive('500');
    await receive('500');
    const [later, sooner] = await lots();
    await client.query(
      `update inventory_lot set expires_on = $2 where id = $1`,
      [later.id, '2026-12-31'],
    );
    await client.query(
      `update inventory_lot set expires_on = $2 where id = $1`,
      [sooner.id, '2026-12-10'],
    );

    await service.waste('milk', { quantity: '600', wasteReason: 'expired' });

    expect(
      Object.fromEntries((await lots()).map((lot) => [lot.id, lot.remaining])),
    ).toEqual({ [sooner.id]: '0.000', [later.id]: '400.000' });
    expect(await allocations()).toEqual([
      { lot_id: sooner.id, quantity: '500.000' },
      { lot_id: later.id, quantity: '100.000' },
    ]);
    await expectInvariant();
  });

  it('沒有到期日的批次排在有到期日的之後', async () => {
    await receive('300');
    await receive('300');
    const [, dated] = await lots();
    await client.query(
      `update inventory_lot set expires_on = '2026-12-20' where id = $1`,
      [dated.id],
    );

    await service.waste('milk', { quantity: '100', wasteReason: 'other' });

    expect(await allocations()).toEqual([
      { lot_id: dated.id, quantity: '100.000' },
    ]);
  });

  it('超賣超過批次總量的部分不分配，之後的進貨先沖銷負數', async () => {
    await receive('300');
    const [lot] = await lots();

    await placeOrder('o1', 2);

    expect(await allocations()).toEqual([
      { lot_id: lot.id, quantity: '300.000' },
    ]);
    await expectInvariant();

    await receive('50');
    expect(await lots()).toHaveLength(1);
    await expectInvariant();

    await receive('200');
    const [, offset] = await lots();
    expect(offset).toMatchObject({ quantity: '150.000', remaining: '150.000' });
    await expectInvariant();
  });

  it('盤盈建批、盤虧依先到期先出扣量', async () => {
    await service.create('milk', { inventoryLevel: '800' });
    const [counted] = await lots();
    expect(counted).toMatchObject({ remaining: '800.000' });
    await expectInvariant();

    await service.create('milk', { inventoryLevel: '500' });
    expect(await allocations()).toEqual([
      { lot_id: counted.id, quantity: '300.000' },
    ]);
    await expectInvariant();
  });

  it('還原訂單時退回原本扣量的批次', async () => {
    await receive('300');
    await receive('300');
    const [first, second] = await lots();

    await placeOrder('o1', 2);
    expect(
      Object.fromEntries((await lots()).map((lot) => [lot.id, lot.remaining])),
    ).toEqual({ [first.id]: '0.000', [second.id]: '200.000' });

    await db.transaction((tx) => service.restoreAll('o1', tx));

    expect(
      Object.fromEntries((await lots()).map((lot) => [lot.id, lot.remaining])),
    ).toEqual({ [first.id]: '300.000', [second.id]: '300.000' });
    expect(await lots()).toHaveLength(2);
    await expectInvariant();
  });

  it('還原超賣的訂單時，退回分配過的量，其餘建立新批', async () => {
    await receive('100');
    await placeOrder('o1', 1);
    await receive('300');
    const [oversold, received] = await lots();
    expect(received.remaining).toBe('200.000');

    await db.transaction((tx) => service.restoreAll('o1', tx));

    const [first, second, rest] = await lots();
    expect([first, second].map(({ id, remaining }) => [id, remaining])).toEqual(
      [
        [oversold.id, '100.000'],
        [received.id, '200.000'],
      ],
    );
    expect(rest).toMatchObject({ quantity: '100.000', remaining: '100.000' });
    await expectInvariant();
  });

  it('自製批次的產出建一批，原料依先到期先出扣量', async () => {
    await addFoam();
    await receive('300');
    await receive('300');
    const [later, sooner] = await lots();
    await client.query(
      `update inventory_lot set expires_on = '2026-12-10' where id = $1`,
      [sooner.id],
    );

    await service.produceBatch(ORG, 'foam', { quantity: '800' });

    expect(await allocations()).toEqual([
      { lot_id: sooner.id, quantity: '300.000' },
      { lot_id: later.id, quantity: '100.000' },
    ]);
    const [produced] = await lots('foam');
    expect(produced).toMatchObject({
      quantity: '800.000',
      remaining: '800.000',
      unit_cost: '0.050000',
    });
    expect(produced.production_batch_id).not.toBeNull();
    await expectInvariant();
  });

  const expiries = async (ingredientId = 'milk') =>
    (
      await client.query<{ expires_on: string | null }>(
        `select to_char(expires_on, 'YYYY-MM-DD') as expires_on
         from inventory_lot where ingredient_id = $1 order by created_at, id`,
        [ingredientId],
      )
    ).rows.map(({ expires_on }) => expires_on);

  it('進貨依食材保存天數從收貨的台灣日期推算到期日，收貨當天算第 1 天', async () => {
    await client.exec(
      `update ingredient set shelf_life_days = 7 where id = 'milk'`,
    );

    await service.receive(
      ORG,
      {
        receivedAt: '2026-12-04T16:30:00Z',
        items: [{ ingredientId: 'milk', quantity: '1000' }],
      },
      null,
    );

    expect(await expiries()).toEqual(['2026-12-11']);
  });

  it('進貨單列帶的到期日優先於保存天數推算', async () => {
    await client.exec(
      `update ingredient set shelf_life_days = 7 where id = 'milk'`,
    );

    await service.receive(
      ORG,
      {
        receivedAt: '2026-12-05T02:00:00Z',
        items: [
          { ingredientId: 'milk', quantity: '1000', expiresOn: '2026-12-08' },
        ],
      },
      null,
    );

    expect(await expiries()).toEqual(['2026-12-08']);
  });

  it('食材沒有保存天數、進貨也沒填到期日時不記到期日', async () => {
    await receive('1000');

    expect(await expiries()).toEqual([null]);
  });

  it('自製批次依來源食譜的保存天數從製作日推算到期日，可由 expiresOn 覆寫', async () => {
    await addFoam();
    await client.exec(
      `update recipe set shelf_life_days = 3 where id = 'foam-recipe'`,
    );
    await receive('1000');

    vi.useFakeTimers({
      now: new Date('2026-12-05T17:00:00Z'),
      toFake: ['Date'],
    });
    const estimated = await service
      .produceBatch(ORG, 'foam', { quantity: '400' })
      .finally(() => vi.useRealTimers());
    const overridden = await service.produceBatch(ORG, 'foam', {
      quantity: '400',
      expiresOn: '2026-12-07',
    });

    const { rows } = await client.query<{
      transaction_id: string;
      expires_on: string | null;
    }>(
      `select transaction_id, to_char(expires_on, 'YYYY-MM-DD') as expires_on
       from inventory_lot where ingredient_id = 'foam'`,
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { transaction_id: estimated.id, expires_on: '2026-12-08' },
        { transaction_id: overridden.id, expires_on: '2026-12-07' },
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(await expiries()).toEqual([null]);
  });

  it('自製批次的推算到期日不晚於扣用的原料批次中最早的到期日', async () => {
    await addFoam();
    await client.exec(
      `update recipe set shelf_life_days = 3 where id = 'foam-recipe'`,
    );
    await receive('300');
    await receive('300');
    await receive('300');
    const [first, second] = await lots();
    await client.query(
      `update inventory_lot set expires_on = '2026-12-06' where id = $1`,
      [first.id],
    );
    await client.query(
      `update inventory_lot set expires_on = '2026-12-01' where id = $1`,
      [second.id],
    );

    vi.useFakeTimers({
      now: new Date('2026-12-02T02:00:00Z'),
      toFake: ['Date'],
    });
    const capped = await service
      .produceBatch(ORG, 'foam', { quantity: '400' })
      .finally(() => vi.useRealTimers());
    const overridden = await service.produceBatch(ORG, 'foam', {
      quantity: '400',
      expiresOn: '2026-12-20',
    });

    const { rows } = await client.query<{
      transaction_id: string;
      expires_on: string | null;
    }>(
      `select transaction_id, to_char(expires_on, 'YYYY-MM-DD') as expires_on
       from inventory_lot where ingredient_id = 'foam'`,
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { transaction_id: capped.id, expires_on: '2026-12-01' },
        { transaction_id: overridden.id, expires_on: '2026-12-20' },
      ]),
    );
  });

  it('來源食譜沒有保存天數時，自製批次取扣用原料批次的最早到期日', async () => {
    await addFoam();
    await receive('1000');
    await client.exec(`update inventory_lot set expires_on = '2026-12-09'`);

    await service.produceBatch(ORG, 'foam', { quantity: '400' });

    expect(await expiries('foam')).toEqual(['2026-12-09']);
  });

  it('來源食譜沒有保存天數時，自製批次不記到期日', async () => {
    await addFoam();
    await receive('1000');

    await service.produceBatch(ORG, 'foam', { quantity: '400' });

    expect(await expiries('foam')).toEqual([null]);
  });

  it('盤盈產生的批次不記到期日', async () => {
    await client.exec(
      `update ingredient set shelf_life_days = 7 where id = 'milk'`,
    );

    await db.transaction((tx) =>
      service.recordCount('milk', { inventoryLevel: '500' }, tx),
    );

    expect(await expiries()).toEqual([null]);
  });

  it('建立食材時帶期初庫存，建立期初批', async () => {
    const created = await ingredients.create(ORG, {
      name: { 'zh-TW': '燕麥奶' },
      unitCode: 'GRM',
      price: '120',
      eligibleQuantity: '1',
      eligibleQuantityUnitCode: 'KGM',
      inventoryLevel: '500',
    });

    expect(await lots(created.id)).toMatchObject([
      { quantity: '500.000', remaining: '500.000', unit_cost: '0.120000' },
    ]);
  });

  it('migration 回填期初批的進價與 unitPriceSql 一致', async () => {
    await addFoam();
    await client.exec(
      `update ingredient set inventory_level = 700 where id = 'milk';
       update ingredient set inventory_level = 300 where id = 'foam';
       insert into ingredient (id, organization_id, name, unit_code, inventory_level, price, eligible_quantity, eligible_quantity_unit_code)
         values ('beans', '${ORG}', '{"zh-TW":"豆子"}', 'GRM', 3, 750, 0.5, 'KGM'),
                ('cups', '${ORG}', '{"zh-TW":"杯子"}', 'H87', 40, 300, 50, 'H87'),
                ('unpriced', '${ORG}', '{"zh-TW":"未定價"}', 'GRM', 10, null, null, null),
                ('empty', '${ORG}', '{"zh-TW":"沒庫存"}', 'GRM', 0, 100, 1, 'KGM');`,
    );
    const backfill = readFileSync('drizzle/0321_inventory_lots.sql', 'utf8')
      .split('--> statement-breakpoint')
      .find((statement) => statement.includes('INSERT INTO "inventory_lot"'))!;

    await client.exec(backfill);

    const backfilled = await client.query<{
      ingredient_id: string;
      quantity: string;
      remaining: string;
      unit_cost: string | null;
    }>(
      'select ingredient_id, quantity, remaining, unit_cost from inventory_lot order by ingredient_id',
    );
    expect(backfilled.rows.map(({ ingredient_id }) => ingredient_id)).toEqual([
      'beans',
      'cups',
      'foam',
      'milk',
      'unpriced',
    ]);
    for (const row of backfilled.rows) {
      const [{ level, unitPrice }] = await db
        .select({ level: ingredient.inventoryLevel, unitPrice: unitPriceSql })
        .from(ingredient)
        .where(eq(ingredient.id, row.ingredient_id));
      expect(row.remaining).toBe(row.quantity);
      expect(row.quantity).toBe(level);
      expect(row.unit_cost).toBe(unitPrice?.toFixed(6) ?? null);
    }
    expect(
      backfilled.rows.find(({ ingredient_id }) => ingredient_id === 'foam')
        ?.unit_cost,
    ).toBe('0.050000');
  });

  describe('開封一個包裝', () => {
    const openedLots = async () =>
      (
        await client.query<{
          id: string;
          quantity: string;
          remaining: string;
          expires_on: string | null;
          opened_at: string | null;
          opened_by: string | null;
          receipt_id: string | null;
          transaction_id: string | null;
          unit_cost: string | null;
        }>(
          `select id, quantity, remaining, to_char(expires_on, 'YYYY-MM-DD') as expires_on,
             to_char(opened_at, 'YYYY-MM-DD"T"HH24:MI:SS') as opened_at, opened_by, receipt_id, transaction_id, unit_cost
           from inventory_lot where ingredient_id = 'milk' order by created_at, id`,
        )
      ).rows;
    const errorCodeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: { getResponse(): { code: string } }) =>
          error.getResponse().code,
      );
    const NOW = new Date('2026-12-04T16:30:00Z');

    beforeEach(() =>
      client.exec(
        `update ingredient set opened_shelf_life_days = 3 where id = 'milk'`,
      ),
    );

    it('批次多於一個包裝時拆出開封的一包，剩餘總和不變', async () => {
      await receive('2500');
      const [source] = await lots();

      const opened = await service.openPackage('milk', 'staff', NOW);

      expect(opened).toEqual({
        id: expect.any(String),
        expiresOn: '2026-12-07',
        openedAt: NOW,
        remaining: '1000.000',
      });
      expect(await openedLots()).toEqual([
        expect.objectContaining({
          id: source.id,
          quantity: '1500.000',
          remaining: '1500.000',
          expires_on: null,
          opened_at: null,
          opened_by: null,
        }),
        {
          id: opened.id,
          quantity: '1000.000',
          remaining: '1000.000',
          expires_on: '2026-12-07',
          opened_at: '2026-12-04T16:30:00',
          opened_by: 'staff',
          receipt_id: source.receipt_id,
          transaction_id: source.transaction_id,
          unit_cost: source.unit_cost,
        },
      ]);
      await expectInvariant();
      expect(await allocations()).toEqual([]);
    });

    it('批次不多於一個包裝時整批開封', async () => {
      await receive('800');
      const [source] = await lots();

      const opened = await service.openPackage('milk', 'staff', NOW);

      expect(opened).toMatchObject({ id: source.id, remaining: '800.000' });
      expect(await openedLots()).toEqual([
        expect.objectContaining({
          id: source.id,
          quantity: '800.000',
          remaining: '800.000',
          expires_on: '2026-12-07',
          opened_at: '2026-12-04T16:30:00',
          opened_by: 'staff',
        }),
      ]);
    });

    it('原到期日較早時保留原到期日', async () => {
      await receive('2000');
      await client.exec(`update inventory_lot set expires_on = '2026-12-06'`);

      const opened = await service.openPackage('milk', 'staff', NOW);

      expect(opened.expiresOn).toBe('2026-12-06');
    });

    it('先到期的未開封批次先開封，已開封的批次不會再被選到', async () => {
      await receive('1000');
      await receive('1000');
      const [later, sooner] = await lots();
      await client.query(
        `update inventory_lot set expires_on = '2026-12-31' where id = $1`,
        [later.id],
      );
      await client.query(
        `update inventory_lot set expires_on = '2026-12-20' where id = $1`,
        [sooner.id],
      );

      expect((await service.openPackage('milk', 'staff', NOW)).id).toBe(
        sooner.id,
      );
      expect((await service.openPackage('milk', 'staff', NOW)).id).toBe(
        later.id,
      );
      expect(await errorCodeOf(service.openPackage('milk', 'staff', NOW))).toBe(
        'noUnopenedLot',
      );
    });

    it('同一天到期時先扣已開封的包裝', async () => {
      await receive('2000');
      await client.exec(`update inventory_lot set expires_on = '2026-12-06'`);
      const opened = await service.openPackage('milk', 'staff', NOW);

      await placeOrder('o1', 1);

      expect(await allocations()).toEqual([
        { lot_id: opened.id, quantity: '200.000' },
      ]);
      await expectInvariant();
    });

    it('食材沒有開封後保存天數、沒有包裝規格或沒有未開封批次時回 400', async () => {
      await receive('1000');
      await client.exec(
        `update ingredient set opened_shelf_life_days = null where id = 'milk'`,
      );
      expect(await errorCodeOf(service.openPackage('milk', 'staff', NOW))).toBe(
        'openedShelfLifeDaysMissing',
      );

      await client.exec(
        `update ingredient set opened_shelf_life_days = 3, eligible_quantity = null, eligible_quantity_unit_code = null where id = 'milk'`,
      );
      expect(await errorCodeOf(service.openPackage('milk', 'staff', NOW))).toBe(
        'openPackageMissing',
      );

      await client.exec(
        `update ingredient set eligible_quantity = 1, eligible_quantity_unit_code = 'LTR' where id = 'milk';
         update inventory_lot set remaining = 0;
         update ingredient set inventory_level = 0 where id = 'milk';`,
      );
      expect(await errorCodeOf(service.openPackage('milk', 'staff', NOW))).toBe(
        'noUnopenedLot',
      );
      expect(
        await errorCodeOf(service.openPackage('missing', 'staff', NOW)),
      ).toBe('ingredientNotFound');
    });

    it('已過期的未開封批次不會被選到', async () => {
      await receive('1000');
      await receive('1000');
      const [expired, fresh] = await lots();
      await client.query(
        `update inventory_lot set expires_on = '2026-12-04' where id = $1`,
        [expired.id],
      );
      await client.query(
        `update inventory_lot set expires_on = '2026-12-05' where id = $1`,
        [fresh.id],
      );

      expect((await service.openPackage('milk', 'staff', NOW)).id).toBe(
        fresh.id,
      );
      expect(await errorCodeOf(service.openPackage('milk', 'staff', NOW))).toBe(
        'noUnopenedLot',
      );
    });

    it('不限量或由來源食譜製成的食材不能開封', async () => {
      await receive('1000');
      await client.exec(
        `update ingredient set unlimited_stock = true where id = 'milk'`,
      );
      expect(await errorCodeOf(service.openPackage('milk', 'staff', NOW))).toBe(
        'unlimitedStockOpen',
      );

      await addFoam();
      expect(await errorCodeOf(service.openPackage('foam', 'staff', NOW))).toBe(
        'openedShelfLifeDaysOnSourcedIngredient',
      );
    });
  });

  describe('到期批次記為報廢', () => {
    const expire = (id: string, expiresOn: string) =>
      client.query(`update inventory_lot set expires_on = $2 where id = $1`, [
        id,
        expiresOn,
      ]);

    it('台灣日期已過到期日的批次全數報廢，當天到期與沒有到期日的保留', async () => {
      await receive('300');
      await receive('200');
      await receive('100');
      await receive('50');
      const [later, today, yesterday, none] = await lots();
      await expire(yesterday.id, '2026-12-04');
      await expire(today.id, '2026-12-05');
      await client.query(
        `update inventory_lot set expires_on = '2026-12-31' where id = $1`,
        [later.id],
      );
      await client.query(
        `update inventory_lot set expires_on = null where id = $1`,
        [none.id],
      );

      const organizations = await service.wasteExpiredLots(
        new Date('2026-12-04T16:00:00Z'),
      );

      expect(organizations).toEqual([ORG]);
      expect(
        (await lots()).find(({ id }) => id === yesterday.id)?.remaining,
      ).toBe('0.000');
      expect((await lots()).find(({ id }) => id === today.id)?.remaining).toBe(
        '200.000',
      );
      expect((await lots()).find(({ id }) => id === later.id)?.remaining).toBe(
        '300.000',
      );
      const {
        rows: [wasted],
      } = await client.query<{
        quantity: string;
        unit_cost: string;
        waste_reason: string;
        created_by: string | null;
      }>(
        `select quantity, unit_cost, waste_reason, created_by from inventory_transaction where waste_reason is not null`,
      );
      expect(wasted).toEqual({
        quantity: '-100.000',
        unit_cost: '0.100000',
        waste_reason: 'expired',
        created_by: null,
      });
      expect(await allocations()).toContainEqual({
        lot_id: yesterday.id,
        quantity: '100.000',
      });
      await expectInvariant();
    });

    it('台灣午夜前不報廢前一天到期的批次', async () => {
      await receive('300');
      const [lot] = await lots();
      await expire(lot.id, '2026-12-04');

      expect(
        await service.wasteExpiredLots(new Date('2026-12-04T15:59:59Z')),
      ).toEqual([]);
      expect((await lots())[0].remaining).toBe('300.000');
    });

    it('無限庫存食材的到期批次不報廢', async () => {
      await receive('300');
      const [lot] = await lots();
      await expire(lot.id, '2026-12-01');
      await client.exec(
        `update ingredient set unlimited_stock = true where id = 'milk'`,
      );

      expect(
        await service.wasteExpiredLots(new Date('2026-12-05T00:00:00Z')),
      ).toEqual([]);
      expect((await lots())[0].remaining).toBe('300.000');
    });

    it('不限量改回追蹤時重新盤點，舊批次換成新批次，不會把剛盤點的量當過期報廢', async () => {
      await receive('300');
      await expire((await lots())[0].id, '2026-12-01');
      await ingredients.update('milk', { unlimitedStock: true });

      await ingredients.update('milk', {
        inventoryLevel: '300',
        unlimitedStock: false,
      });

      expect(
        await service.wasteExpiredLots(new Date('2026-12-05T00:00:00Z')),
      ).toEqual([]);
      expect((await lots()).map(({ remaining }) => remaining).sort()).toEqual([
        '0.000',
        '300.000',
      ]);
      await expectInvariant();
    });

    it('庫存降到門檻時發出低庫存事件', async () => {
      const events = new EventEmitter2();
      const emitted = vi.fn();
      events.on('inventory.lowStockReached', emitted);
      const notifying = new InventoryTransactionsService(
        db,
        events,
        new IngredientPriceHistoryService(db),
      );
      await client.exec(
        `update ingredient set low_stock_threshold = 100 where id = 'milk'`,
      );
      await receive('300');
      await receive('50');
      const [expired] = await lots();
      await expire(expired.id, '2026-12-01');

      await notifying.wasteExpiredLots(new Date('2026-12-05T00:00:00Z'));

      expect(emitted).toHaveBeenCalledWith({
        organizationId: ORG,
        ingredients: [{ id: 'milk', name: { 'zh-TW': '牛奶' } }],
      });
      await expectInvariant();
    });
  });

  describe('扣量的成本取自扣用批次的進價', () => {
    const setLotCost = (id: string, unitCost: string | null) =>
      client.query(`update inventory_lot set unit_cost = $2 where id = $1`, [
        id,
        unitCost,
      ]);

    const deductionCosts = async () =>
      (
        await client.query<{ unit_cost: string | null }>(
          `select unit_cost from inventory_transaction where quantity < 0 order by created_at, id`,
        )
      ).rows.map(({ unit_cost }) => unit_cost);

    it('耗損跨批扣用時，依分配量加權各批進價', async () => {
      await receive('500');
      await receive('500');
      const [first, second] = await lots();
      await setLotCost(first.id, '0.150000');
      await setLotCost(second.id, '0.200000');

      const wasted = await service.waste('milk', {
        quantity: '600',
        wasteReason: 'other',
      });

      expect(wasted.unitCost).toBe('0.158333');
      expect(await deductionCosts()).toEqual(['0.158333']);
    });

    it('產品耗損回傳扣用批次的進價', async () => {
      await receive('500');
      const [lot] = await lots();
      await setLotCost(lot.id, '0.150000');

      const [wasted] = await service.wasteProduct(ORG, {
        menuItemId: 'latte',
        servings: 1,
        wasteReason: 'other',
      });

      expect(wasted.unitCost).toBe('0.150000');
      expect(await deductionCosts()).toEqual(['0.150000']);
    });

    it('扣用的批次沒有進價時，維持食材目前單價', async () => {
      await receive('500');
      await receive('500');
      const [first, second] = await lots();
      await setLotCost(first.id, '0.150000');
      await setLotCost(second.id, null);

      const wasted = await service.waste('milk', {
        quantity: '600',
        wasteReason: 'other',
      });

      expect(wasted.unitCost).toBe('0.100000');
      expect(await deductionCosts()).toEqual(['0.100000']);
    });

    it('盤虧取扣用批次的進價', async () => {
      await receive('500');
      const [lot] = await lots();
      await setLotCost(lot.id, '0.150000');

      const counted = await service.create('milk', { inventoryLevel: '400' });

      expect(counted.unitCost).toBe('0.150000');
      expect(await deductionCosts()).toEqual(['0.150000']);
    });

    it.each(['5', '1000'])(
      '換計量單位並重新盤點成 %s 後，扣量取新規格的進價',
      async (inventoryLevel) => {
        await receive('1000');

        await ingredients.update('milk', {
          eligibleQuantity: '1',
          eligibleQuantityUnitCode: 'H87',
          inventoryLevel,
          price: '20',
          unitCode: 'H87',
        });
        const wasted = await service.waste('milk', {
          quantity: '1',
          wasteReason: 'other',
        });

        expect(wasted.unitCost).toBe('20.000000');
        await expectInvariant();
      },
    );

    it('換計量單位並盤點成 0 後，沒有剩餘的批次', async () => {
      await receive('1000');

      await ingredients.update('milk', {
        eligibleQuantity: '1',
        eligibleQuantityUnitCode: 'H87',
        inventoryLevel: '0',
        unitCode: 'H87',
      });

      expect((await lots()).map(({ remaining }) => remaining)).toEqual([
        '0.000',
      ]);
      await expectInvariant();
    });

    it('訂單消耗取扣用批次的進價', async () => {
      await receive('500');
      const [lot] = await lots();
      await setLotCost(lot.id, '0.150000');

      await placeOrder('o1', 1);

      expect(await deductionCosts()).toEqual(['0.150000']);
    });

    it('超賣超出批次時，訂單消耗不記成本', async () => {
      await receive('300');
      const [lot] = await lots();
      await setLotCost(lot.id, '0.150000');

      await placeOrder('o1', 2);

      expect(await deductionCosts()).toEqual([null]);
    });
  });

  describe('批次列表', () => {
    const NOW = new Date('2026-12-04T16:30:00Z');

    it('依先到期先出的扣用順序列出有剩餘的批次，帶開封者', async () => {
      await client.exec(
        `update ingredient set opened_shelf_life_days = 3 where id = 'milk'`,
      );
      await receive('1000');
      await receive('1000');
      await receive('500');
      const [later, sooner, used] = await lots();
      await client.query(
        `update inventory_lot set expires_on = '2026-12-31' where id = $1`,
        [later.id],
      );
      await client.query(
        `update inventory_lot set expires_on = '2026-12-20' where id = $1`,
        [sooner.id],
      );
      await client.query(
        `update inventory_lot set expires_on = '2026-12-10', remaining = 0 where id = $1`,
        [used.id],
      );
      await client.exec(
        `update ingredient set inventory_level = 2000 where id = 'milk'`,
      );
      const opened = await service.openPackage('milk', 'staff', NOW);

      expect(await service.findLots('milk', true)).toEqual([
        expect.objectContaining({
          id: opened.id,
          expiresOn: '2026-12-07',
          openedAt: NOW,
          openedBy: 'staff',
          openedByName: 'Staff',
          openedByEmail: 'staff@example.com',
          remaining: '1000.000',
          receiptId: sooner.receipt_id,
          unitCost: sooner.unit_cost,
        }),
        expect.objectContaining({
          id: later.id,
          expiresOn: '2026-12-31',
          openedAt: null,
          openedBy: null,
          openedByName: null,
          openedByEmail: null,
          quantity: '1000.000',
          remaining: '1000.000',
        }),
      ]);
    });

    it('沒有 purchasing 權限時不回傳進價', async () => {
      await receive('1000');

      const [lot] = await service.findLots('milk', false);

      expect(lot).not.toHaveProperty('unitCost');
    });
  });

  describe('供應商批號與停用批次', () => {
    const receiveLot = (quantity: string, supplierLotNumber?: string) =>
      service.receive(
        ORG,
        { items: [{ ingredientId: 'milk', quantity, supplierLotNumber }] },
        null,
      );

    const milk = async () =>
      (
        await db
          .select({ level: ingredient.inventoryLevel })
          .from(ingredient)
          .where(eq(ingredient.id, 'milk'))
      )[0].level;

    const states = async () =>
      (await service.findLots('milk', true)).map(
        ({ heldQuantity, id, remaining }) => ({ heldQuantity, id, remaining }),
      );

    const hold = (lotId: string, reason = '供應商通知回收') =>
      service.holdLot('milk', lotId, { reason }, 'staff');

    it('點收時記下的批號出現在進貨明細與批次，庫存為負而沒有建批時也不會遺失', async () => {
      const receipt = await receiveLot('300', 'L-001');
      expect(receipt.inventoryTransactions[0].supplierLotNumber).toBe('L-001');
      expect((await service.findLots('milk', true))[0].supplierLotNumber).toBe(
        'L-001',
      );

      await placeOrder('o1', 5);
      const absorbed = await receiveLot('100', 'L-002');
      expect(await lots()).toHaveLength(1);
      expect(absorbed.inventoryTransactions[0].supplierLotNumber).toBe('L-002');
    });

    it('空白批號存成 null', async () => {
      const receipt = await receiveLot('300', '');
      expect(receipt.inventoryTransactions[0].supplierLotNumber).toBeNull();
    });

    it('停用後不算可用庫存，扣料改用其他批次，並留下操作人與原因', async () => {
      await receiveLot('300', 'L-001');
      await receiveLot('500', 'L-002');
      const [bad, good] = await lots();

      await hold(bad.id);

      expect(await milk()).toBe('500.000');
      await expectInvariant();
      expect(await service.findLots('milk', true)).toEqual([
        expect.objectContaining({ id: good.id, heldAt: null }),
        expect.objectContaining({
          id: bad.id,
          heldAt: expect.any(Date),
          heldBy: 'staff',
          heldByEmail: 'staff@example.com',
          heldByName: 'Staff',
          heldQuantity: '300.000',
          holdReason: '供應商通知回收',
          remaining: '0.000',
        }),
      ]);
      const {
        data: [transaction],
      } = await service.findAll('milk');
      expect(transaction).toMatchObject({
        createdBy: 'staff',
        note: '供應商通知回收',
        quantity: '-300.000',
        reason: 'hold',
      });

      await placeOrder('o1', 1);
      expect((await allocations()).at(-1)).toEqual({
        lot_id: good.id,
        quantity: '200.000',
      });
      await expectInvariant();
    });

    it('同一次入庫已開封的部分與相同批號的其他進貨一起停用，其他批號不受影響', async () => {
      await client.exec(
        `update ingredient set opened_shelf_life_days = 3 where id = 'milk'`,
      );
      await receiveLot('2000', 'L-001');
      await receiveLot('500', 'l-001');
      await receiveLot('700', 'L-002');
      await service.openPackage('milk', 'staff');
      const other = (await lots()).find(
        ({ quantity }) => quantity === '700.000',
      )!;
      const target = (await lots()).find(
        ({ quantity }) => quantity === '500.000',
      )!;

      await hold(target.id);

      expect(await milk()).toBe('700.000');
      expect(
        (await states()).filter(({ heldQuantity }) => !heldQuantity),
      ).toEqual([{ heldQuantity: null, id: other.id, remaining: '700.000' }]);
      expect(await states()).toHaveLength(4);
      await expectInvariant();
    });

    it('不會停用別的食材的批次，即使批號相同', async () => {
      await client.exec(
        `insert into ingredient (id, organization_id, name, unit_code, inventory_level)
           values ('cream', '${ORG}', '{"zh-TW":"鮮奶油"}', 'MLT', 0);`,
      );
      await receiveLot('300', 'L-001');
      await service.receive(
        ORG,
        {
          items: [
            {
              ingredientId: 'cream',
              quantity: '400',
              supplierLotNumber: 'L-001',
            },
          ],
        },
        null,
      );
      const [bad] = await lots();

      await hold(bad.id);

      expect((await lots('cream'))[0].remaining).toBe('400.000');
      await expect(
        service.holdLot('cream', bad.id, { reason: 'x' }, 'staff'),
      ).rejects.toMatchObject({ response: { code: 'lotNotFound' } });
    });

    it('停用中的批次不能開封，到期也不自動報廢', async () => {
      await client.exec(
        `update ingredient set opened_shelf_life_days = 3 where id = 'milk'`,
      );
      await receiveLot('300');
      const [bad] = await lots();
      await client.query(
        `update inventory_lot set expires_on = '2020-01-01' where id = $1`,
        [bad.id],
      );
      await hold(bad.id);

      await expect(service.openPackage('milk', 'staff')).rejects.toMatchObject({
        response: { code: 'noUnopenedLot' },
      });
      expect(await service.wasteExpiredLots()).toEqual([]);
      expect(await states()).toEqual([
        { heldQuantity: '300.000', id: bad.id, remaining: '0.000' },
      ]);
    });

    it('取消訂單退回停用中的批次時，退回的量也維持停用', async () => {
      await receiveLot('500');
      const [bad] = await lots();
      await placeOrder('o1', 1);
      await hold(bad.id);

      await db.transaction((tx) => service.restoreAll('o1', tx));

      expect(await milk()).toBe('0.000');
      expect(await states()).toEqual([
        { heldQuantity: '500.000', id: bad.id, remaining: '0.000' },
      ]);
      await expectInvariant();
    });

    it('解除停用後量回到原批次', async () => {
      await receiveLot('300');
      await receiveLot('200');
      const [bad] = await lots();
      await hold(bad.id);

      await service.releaseLot('milk', bad.id, '供應商確認沒問題', 'staff');

      expect(await milk()).toBe('500.000');
      expect(await states()).toContainEqual({
        heldQuantity: null,
        id: bad.id,
        remaining: '300.000',
      });
      expect(await lots()).toHaveLength(2);
      expect((await service.findAll('milk')).data[0]).toMatchObject({
        note: '供應商確認沒問題',
        quantity: '300.000',
        reason: 'release',
      });
      await expectInvariant();
    });

    it('停用期間超賣時，解除停用先沖銷負數', async () => {
      await receiveLot('300');
      const [bad] = await lots();
      await hold(bad.id);
      await placeOrder('o1', 1);
      expect(await milk()).toBe('-200.000');

      await service.releaseLot('milk', bad.id, null, 'staff');

      expect(await milk()).toBe('100.000');
      expect(await states()).toEqual([
        { heldQuantity: null, id: bad.id, remaining: '100.000' },
      ]);
      await expectInvariant();
    });

    it('報廢只扣停用的那批，不動先到期的其他批次，成本取自該批進價', async () => {
      await receiveLot('300');
      await receiveLot('200');
      const [bad, good] = await lots();
      await client.query(
        `update inventory_lot set unit_cost = 0.5 where id = $1`,
        [bad.id],
      );
      await client.query(
        `update inventory_lot set expires_on = '2099-01-01' where id = $1`,
        [good.id],
      );
      await hold(bad.id);

      await service.discardLot('milk', bad.id, null, 'staff');

      expect(await milk()).toBe('200.000');
      expect(await states()).toEqual([
        { heldQuantity: null, id: good.id, remaining: '200.000' },
      ]);
      expect((await service.findAll('milk')).data[0]).toMatchObject({
        createdBy: 'staff',
        quantity: '-300.000',
        reason: 'waste',
        unitCost: '0.500000',
        wasteReason: 'unsafe',
      });
      await expectInvariant();
    });

    it('重複停用、停用已用完的批次、處理沒停用的批次與不限量的食材都會拒絕', async () => {
      await receiveLot('200');
      const [lot] = await lots();

      await expect(
        service.releaseLot('milk', lot.id, null, 'staff'),
      ).rejects.toMatchObject({ response: { code: 'lotNotHeld' } });
      await expect(
        service.discardLot('milk', lot.id, null, 'staff'),
      ).rejects.toMatchObject({ response: { code: 'lotNotHeld' } });

      await client.exec(
        `update ingredient set unlimited_stock = true where id = 'milk'`,
      );
      await expect(hold(lot.id)).rejects.toMatchObject({
        response: { code: 'unlimitedStockHold' },
      });
      await client.exec(
        `update ingredient set unlimited_stock = false where id = 'milk'`,
      );

      await hold(lot.id);
      await expect(hold(lot.id)).rejects.toMatchObject({
        response: { code: 'lotAlreadyHeld' },
      });
      await service.releaseLot('milk', lot.id, null, 'staff');
      await placeOrder('o1', 1);
      await expect(hold(lot.id)).rejects.toMatchObject({
        response: { code: 'lotEmpty' },
      });
    });

    it('有停用中的批次時不能更換計量單位', async () => {
      await receiveLot('200');
      const [lot] = await lots();
      await hold(lot.id);

      await expect(
        ingredients.update('milk', {
          eligibleQuantity: '1',
          eligibleQuantityUnitCode: 'H87',
          inventoryLevel: '0',
          unitCode: 'H87',
        }),
      ).rejects.toMatchObject({ response: { code: 'unitCodeWithHeldLot' } });
    });

    it('列出直接與經由自製食材用到的品項', async () => {
      await addFoam();
      await client.exec(
        `insert into catalog_item (id, name, sort_order) values ('foamy', '{"zh-TW":"奶蓋茶"}', 1), ('tea', '{"zh-TW":"紅茶"}', 2);
         insert into menu_item (id, menu_id, catalog_item_id) values ('foamy', 'menu', 'foamy'), ('tea', 'menu', 'tea');
         insert into recipe (id, organization_id, menu_item_id, name) values ('foamy-recipe', '${ORG}', 'foamy', '{"zh-TW":"奶蓋茶"}'), ('tea-recipe', '${ORG}', 'tea', '{"zh-TW":"紅茶"}');
         insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('foamy-foam', 'foamy-recipe', 'foam', '30');`,
      );

      expect(
        (await service.findMenuItems('milk')).map(({ id, type }) => [type, id]),
      ).toEqual([
        ['menuItem', 'latte'],
        ['menuItem', 'foamy'],
      ]);
    });
  });
});
