import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { InventoryTransactionsService } from './inventory-transactions.service.js';

const ORG = 'org';

describe('食材庫存批次與先到期先出', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: InventoryTransactionsService;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new InventoryTransactionsService(db, new EventEmitter2());
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate "order", recipe, ingredient, menu, organization cascade',
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${ORG}', 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into ingredient (id, organization_id, name, unit_code, inventory_level, price, eligible_quantity, eligible_quantity_unit_code)
         values ('milk', '${ORG}', '{"zh-TW":"牛奶"}', 'MLT', 0, 100, 1, 'LTR');
       insert into menu_item (id, menu_id, name) values ('latte', 'menu', '{"zh-TW":"拿鐵"}');
       insert into recipe (id, organization_id, menu_item_id, name) values ('latte-recipe', '${ORG}', 'latte', '{"zh-TW":"拿鐵"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('latte-milk', 'latte-recipe', 'milk', '200');`,
    );
  });

  const receive = (quantity: string) =>
    service.receive(ORG, { items: [{ ingredientId: 'milk', quantity }] }, null);

  const lots = async () =>
    (
      await client.query<{
        id: string;
        quantity: string;
        remaining: string;
        unit_cost: string | null;
        receipt_id: string | null;
        transaction_id: string | null;
      }>(
        `select id, quantity, remaining, unit_cost, receipt_id, transaction_id
         from inventory_lot where ingredient_id = 'milk' order by created_at, id`,
      )
    ).rows;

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
      `update inventory_lot set expires_at = $2 where id = $1`,
      [later.id, '2026-12-31'],
    );
    await client.query(
      `update inventory_lot set expires_at = $2 where id = $1`,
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
      `update inventory_lot set expires_at = '2026-12-20' where id = $1`,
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
});
