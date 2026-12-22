import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { DAY_MS } from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  inventoryLot,
  inventoryTransaction,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import { modifier, offer } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { MENU_UPDATED_EVENT } from '../events/menu-updated.event.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import {
  InsufficientStockError,
  InventoryTransactionsService,
} from './inventory-transactions.service.js';
import { MenuStockService, keepAutoSoldOut } from './menu-stock.service.js';
import { businessDayOf, dailyLimitChanges } from './offer-daily-limit.js';

const defaultBusinessDay = businessDayOf(openingCalendar(null, []));

const ORG = 'org';

describe('庫存扣除、還原與自動售完', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: InventoryTransactionsService;
  let menuStock: MenuStockService;
  let eventEmitter: EventEmitter2;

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
    eventEmitter = new EventEmitter2();
    menuStock = new MenuStockService(db, eventEmitter);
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
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');`,
    );
  });

  const addItem = async (
    id: string,
    {
      autoSoldOut = false,
      availability = 'InStock',
      remaining,
    }: {
      autoSoldOut?: boolean;
      availability?: 'InStock' | 'SoldOut';
      remaining?: number | null;
    } = {},
  ) => {
    await client.query(
      `insert into menu_item (id, menu_id, name) values ($1, 'menu', $2)`,
      [id, JSON.stringify({ 'zh-TW': id })],
    );
    await client.query(
      `insert into offer (id, menu_item_id, price, availability, auto_sold_out, inventory_level)
       values ($1, $2, 100, $3, $4, $5)`,
      [
        `${id}-offer`,
        id,
        availability,
        autoSoldOut,
        remaining === undefined ? null : JSON.stringify({ value: remaining }),
      ],
    );
  };

  const addIngredient = (
    id: string,
    inventoryLevel: string,
    lowStockThreshold: string | null = null,
  ) =>
    client.query(
      `insert into ingredient (id, organization_id, name, unit_code, inventory_level, low_stock_threshold)
       values ($1, $2, $3, 'MLT', $4, $5)`,
      [
        id,
        ORG,
        JSON.stringify({ 'zh-TW': id }),
        inventoryLevel,
        lowStockThreshold,
      ],
    );

  const setUnlimited = (id: string, unlimited = true) =>
    client.query(`update ingredient set unlimited_stock = $2 where id = $1`, [
      id,
      unlimited,
    ]);

  const addRecipe = async (
    menuItemId: string,
    materials: Record<string, string>,
    recipeYield = 1,
  ) => {
    await client.query(
      `insert into recipe (id, organization_id, menu_item_id, name, recipe_yield)
       values ($1, $2, $3, '{"zh-TW":"食譜"}', $4)`,
      [`${menuItemId}-recipe`, ORG, menuItemId, recipeYield],
    );
    for (const [ingredientId, requiredQuantity] of Object.entries(materials))
      await client.query(
        `insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity)
         values ($1, $2, $3, $4)`,
        [
          `${menuItemId}-${ingredientId}`,
          `${menuItemId}-recipe`,
          ingredientId,
          requiredQuantity,
        ],
      );
  };

  const addModifier = async (
    id: string,
    {
      autoSoldOut = false,
      availability = 'InStock',
      remaining,
      rowId = id,
    }: {
      autoSoldOut?: boolean;
      availability?: 'InStock' | 'SoldOut';
      remaining?: number;
      // 本店覆寫列的 id；搬移過的選項與目錄 id 相同，PR 5c 起新建的不同
      rowId?: string;
    } = {},
  ) => {
    await client.query(
      `insert into modifier_group (id, menu_id, display_name) values ($1, 'menu', '{"zh-TW":"群組"}')
       on conflict do nothing`,
      ['group'],
    );
    await client.query(
      `insert into catalog_modifier_group (id, display_name) values ($1, '{"zh-TW":"群組"}')
       on conflict do nothing`,
      ['group'],
    );
    await client.query(
      `insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ($1, 'group', $2)`,
      [id, JSON.stringify({ 'zh-TW': id })],
    );
    await client.query(
      `insert into modifier (id, modifier_group_id, menu_id, catalog_modifier_id, display_name, availability, auto_sold_out, inventory_level) values ($1, 'group', 'menu', $2, $3, $4, $5, $6)`,
      [
        rowId,
        id,
        JSON.stringify({ 'zh-TW': id }),
        availability,
        autoSoldOut,
        remaining === undefined ? null : JSON.stringify({ value: remaining }),
      ],
    );
  };

  const modifierRemainingOf = async (modifierId: string) => {
    const {
      rows: [row],
    } = await client.query<{ inventory_level: { value?: number } | null }>(
      `select inventory_level from modifier where id = $1`,
      [modifierId],
    );
    return row.inventory_level?.value;
  };

  const addModifierRecipe = async (
    modifierId: string,
    materials: Record<string, string>,
  ) => {
    await client.query(
      `insert into recipe (id, organization_id, modifier_id, name) values ($1, $2, $3, '{"zh-TW":"選項食譜"}')`,
      [`${modifierId}-recipe`, ORG, modifierId],
    );
    for (const [ingredientId, requiredQuantity] of Object.entries(materials))
      await client.query(
        `insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity)
         values ($1, $2, $3, $4)`,
        [
          `${modifierId}-${ingredientId}`,
          `${modifierId}-recipe`,
          ingredientId,
          requiredQuantity,
        ],
      );
  };

  const modifierSnapshot = (modifierId: string) => ({
    modifierGroupId: 'group',
    modifierGroupName: '群組',
    modifierId,
    modifierName: modifierId,
    priceAdjustment: null,
  });

  const addOrder = async (
    id: string,
    items: {
      menuItemId: string;
      quantity: number;
      addOns?: string[];
      addOnModifiers?: string[];
      modifiers?: string[];
    }[],
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', '1', 'Cash', $2, 100)`,
      [id, ORG],
    );
    for (const [
      index,
      {
        addOns = [],
        addOnModifiers = [],
        menuItemId,
        modifiers = [],
        quantity,
      },
    ] of items.entries())
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, add_ons, modifiers)
         values ($1, $2, $3, $3, $4, 100, $5, $6)`,
        [
          `${id}-${index}`,
          id,
          menuItemId,
          quantity,
          JSON.stringify(
            addOns.map((addOnId) => ({
              menuItemId: addOnId,
              menuItemName: addOnId,
              modifiers: addOnModifiers.map(modifierSnapshot),
              unitPrice: '10',
            })),
          ),
          JSON.stringify(modifiers.map(modifierSnapshot)),
        ],
      );
  };

  const remainingOf = async (menuItemId: string) => {
    const {
      rows: [row],
    } = await client.query<{ inventory_level: { value?: number } | null }>(
      `select inventory_level from offer where menu_item_id = $1`,
      [menuItemId],
    );
    return row.inventory_level?.value;
  };

  const availabilityOf = async (menuItemId: string) => {
    const {
      rows: [row],
    } = await client.query<{ availability: string; auto_sold_out: boolean }>(
      `select availability, auto_sold_out from offer where menu_item_id = $1`,
      [menuItemId],
    );
    return row;
  };

  const modifierAvailabilityOf = async (modifierId: string) => {
    const {
      rows: [row],
    } = await client.query<{ availability: string; auto_sold_out: boolean }>(
      `select availability, auto_sold_out from modifier where id = $1`,
      [modifierId],
    );
    return row;
  };

  const levelOf = async (ingredientId: string) => {
    const {
      rows: [row],
    } = await client.query<{ inventory_level: string }>(
      `select inventory_level from ingredient where id = $1`,
      [ingredientId],
    );
    return Number(row.inventory_level);
  };

  const consume = (orderId: string, enforceStock = false) =>
    db.transaction((tx) => service.consume(orderId, tx, { enforceStock }));

  const restore = (orderId: string) =>
    db.transaction((tx) => service.restoreAll(orderId, tx));

  describe('定價的剩餘數量', () => {
    it('下單扣掉主品項與加購的份數，取消後照扣掉的份數還回去', async () => {
      await addItem('cake', { remaining: 5 });
      await addItem('cream', { remaining: 3 });
      await addOrder('o1', [
        { menuItemId: 'cake', quantity: 2, addOns: ['cream'] },
      ]);

      const { offerStockChanged } = await consume('o1', true);

      expect(offerStockChanged).toBe(true);
      expect(await remainingOf('cake')).toBe(3);
      expect(await remainingOf('cream')).toBe(1);

      await expect(restore('o1')).resolves.toBe(true);
      expect(await remainingOf('cake')).toBe(5);
      expect(await remainingOf('cream')).toBe(3);
    });

    it('同一筆訂單還原兩次只會還一次', async () => {
      await addItem('cake', { remaining: 5 });
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 2 }]);
      await consume('o1', true);

      await restore('o1');
      await expect(restore('o1')).resolves.toBe(false);

      expect(await remainingOf('cake')).toBe(5);
    });

    it('剩餘數量不夠時建單會被擋下，數量不變', async () => {
      await addItem('cake', { remaining: 1 });
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 2 }]);

      await expect(consume('o1', true)).rejects.toEqual(
        new InsufficientStockError({ menuItemId: 'cake' }),
      );
      expect(await remainingOf('cake')).toBe(1);
    });

    it('不檢查時（已付款的異常單補回）最多扣到 0，還原時只還實際扣掉的份數', async () => {
      await addItem('cake', { remaining: 1 });
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 3 }]);

      await consume('o1');
      expect(await remainingOf('cake')).toBe(0);

      await restore('o1');
      expect(await remainingOf('cake')).toBe(1);
    });

    it('選項依選了它的品項與加購份數合計扣，取消後照扣掉的份數還回去', async () => {
      await addItem('pasta');
      await addItem('meatball');
      await addModifier('cheese', { remaining: 10 });
      await addOrder('o1', [
        {
          menuItemId: 'pasta',
          quantity: 2,
          modifiers: ['cheese'],
          addOns: ['meatball'],
          addOnModifiers: ['cheese'],
        },
        { menuItemId: 'pasta', quantity: 3, modifiers: ['cheese'] },
      ]);

      const { offerStockChanged } = await consume('o1', true);

      expect(offerStockChanged).toBe(true);
      expect(await modifierRemainingOf('cheese')).toBe(3);
      const {
        rows: [held],
      } = await client.query<{ held_modifier_stock: unknown }>(
        `select held_modifier_stock from "order" where id = 'o1'`,
      );
      expect(held.held_modifier_stock).toEqual({ cheese: 7 });

      await expect(restore('o1')).resolves.toBe(true);
      expect(await modifierRemainingOf('cheese')).toBe(10);
    });

    it('選項剩餘數量不夠時建單會被擋下並指出選項，品項與選項的數量都不變', async () => {
      await addItem('pasta', { remaining: 5 });
      await addModifier('cheese', { remaining: 1 });
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 2, modifiers: ['cheese'] },
      ]);

      await expect(consume('o1', true)).rejects.toEqual(
        new InsufficientStockError({ modifierId: 'cheese' }),
      );
      expect(await remainingOf('pasta')).toBe(5);
      expect(await modifierRemainingOf('cheese')).toBe(1);
    });

    it('先依 id 遞增鎖定價，再依 id 遞增鎖選項', async () => {
      const queries: string[] = [];
      const logged = drizzle(client, {
        schema,
        logger: { logQuery: (query) => queries.push(query) },
      }) as unknown as DrizzleDB;
      await addItem('pasta', { remaining: 5 });
      await addModifier('cheese', { remaining: 5 });
      await addModifier('basil', { remaining: 5 });
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 1, modifiers: ['cheese', 'basil'] },
      ]);

      await logged.transaction((tx) =>
        new InventoryTransactionsService(
          logged,
          new EventEmitter2(),
          new IngredientPriceHistoryService(logged),
        ).consume('o1', tx, { enforceStock: true }),
      );

      const locks = queries.filter((query) => query.endsWith('for update'));
      expect(locks).toEqual([
        expect.stringMatching(/from "offer" .*order by "offer"\."id" asc/),
        expect.stringMatching(
          /from "modifier" .*order by "modifier"\."id" asc/,
        ),
      ]);
    });

    it('不限量的品項不扣也不記', async () => {
      await addItem('latte', { remaining: null });
      await addOrder('o1', [{ menuItemId: 'latte', quantity: 2 }]);

      const { offerStockChanged } = await consume('o1', true);

      expect(offerStockChanged).toBe(false);
      expect(await remainingOf('latte')).toBeNull();
    });
  });

  describe('食材', () => {
    it('盤點回應只在有採購權限時帶進價', async () => {
      await addIngredient('milk', '0.000');
      await client.query(
        `update ingredient set price = 100, eligible_quantity = 1000, eligible_quantity_unit_code = 'MLT' where id = 'milk'`,
      );

      const visible = await service.create('milk', { inventoryLevel: '500' });
      const hidden = await service.create(
        'milk',
        { inventoryLevel: '1000' },
        { canReadPurchasing: false },
      );

      expect(visible.unitCost).toEqual(expect.any(String));
      expect(hidden.unitCost).toBeUndefined();
      expect(hidden).toMatchObject({ balance: '1000.000', reason: 'count' });
    });

    it('異動列表回傳訂單編號與取餐號碼，兩者都能快速搜尋且總數一致', async () => {
      await addItem('latte');
      await addIngredient('milk', '1000.000');
      await addRecipe('latte', { milk: '200' });
      for (const [id, orderNumber, confirmationNumber] of [
        ['o1', '71', 'BIRUAAA'],
        ['o2', '82', 'BIRUBBB'],
      ]) {
        await addOrder(id, [{ menuItemId: 'latte', quantity: 1 }]);
        await client.query(
          `update "order" set order_number = $2, confirmation_number = $3 where id = $1`,
          [id, orderNumber, confirmationNumber],
        );
        await consume(id);
      }
      await service.create('milk', { inventoryLevel: '500' });

      const all = await service.findAll('milk');
      expect(all.total).toBe(3);
      expect(all.data).toContainEqual(
        expect.objectContaining({
          reason: 'count',
          confirmationNumber: null,
          orderNumber: null,
        }),
      );
      for (const quickFilterValue of ['biruaaa', '71'])
        expect(await service.findAll('milk', { quickFilterValue })).toEqual({
          data: [
            expect.objectContaining({
              orderId: 'o1',
              confirmationNumber: 'BIRUAAA',
              orderNumber: '71',
            }),
          ],
          total: 1,
        });
    });

    it('只回傳這次從高於門檻跌到門檻以下的食材', async () => {
      await addItem('latte');
      await addIngredient('crossed', '10.200', '10');
      await addIngredient('alreadyAtThreshold', '10.000', '10');
      await addIngredient('stillAbove', '20.000', '10');
      await addIngredient('noThreshold', '5');
      await addRecipe(
        'latte',
        {
          alreadyAtThreshold: '1',
          crossed: '1',
          noThreshold: '1',
          stillAbove: '1',
        },
        3,
      );
      await addOrder('o1', [{ menuItemId: 'latte', quantity: 1 }]);

      const { lowStock } = await consume('o1');

      expect(lowStock).toEqual([
        { id: 'crossed', name: { 'zh-TW': 'crossed' } },
      ]);
      expect(await levelOf('noThreshold')).toBeCloseTo(4.667, 3);
    });

    it('多個品項共用的食材合計不夠時照樣建單，扣成負數並標記超賣', async () => {
      await addItem('latte');
      await addItem('cappuccino');
      await addIngredient('milk', '300');
      await addRecipe('latte', { milk: '200' });
      await addRecipe('cappuccino', { milk: '150' });
      await addOrder('o1', [
        { menuItemId: 'latte', quantity: 1 },
        { menuItemId: 'cappuccino', quantity: 1 },
      ]);

      const { lowStock } = await consume('o1', true);

      expect(await levelOf('milk')).toBe(-50);
      expect(lowStock).toEqual([
        { id: 'milk', name: { 'zh-TW': 'milk' }, oversold: true },
      ]);
    });

    it('已付款訂單補扣時食材不夠也扣成負數並標記提醒', async () => {
      await addItem('latte');
      await addIngredient('milk', '100');
      await addRecipe('latte', { milk: '300' });
      await addOrder('o1', [{ menuItemId: 'latte', quantity: 1 }]);

      const { lowStock } = await consume('o1');

      expect(await levelOf('milk')).toBe(-200);
      expect(lowStock).toEqual([
        { id: 'milk', name: { 'zh-TW': 'milk' }, oversold: true },
      ]);
    });

    it('已經是負數時再超賣不重複提醒', async () => {
      await addItem('latte');
      await addIngredient('milk', '-200');
      await addRecipe('latte', { milk: '300' });
      await addOrder('o1', [{ menuItemId: 'latte', quantity: 1 }]);

      const { lowStock } = await consume('o1');

      expect(await levelOf('milk')).toBe(-500);
      expect(lowStock).toEqual([]);
    });

    it('不限量的食材不擋單、不扣也不記', async () => {
      await addItem('tea');
      await addIngredient('water', '0');
      await addIngredient('leaves', '10');
      await setUnlimited('water');
      await addRecipe('tea', { leaves: '1', water: '300' });
      await addOrder('o1', [{ menuItemId: 'tea', quantity: 2 }]);

      await expect(consume('o1', true)).resolves.toBeDefined();

      expect(await levelOf('water')).toBe(0);
      expect(await levelOf('leaves')).toBe(8);
      const { rows } = await client.query(
        `select 1 from inventory_transaction where ingredient_id = 'water'`,
      );
      expect(rows).toHaveLength(0);
    });

    it('選項的食譜依份數扣，加料內的選項也算，取消時一起還回去', async () => {
      await addItem('pasta');
      await addItem('meatball');
      await addModifier('large');
      await addModifier('cheese');
      await addIngredient('noodle', '1000');
      await addIngredient('parmesan', '100');
      await addRecipe('pasta', { noodle: '100' });
      await addModifierRecipe('large', { noodle: '50' });
      await addModifierRecipe('cheese', { parmesan: '10' });
      await addOrder('o1', [
        {
          menuItemId: 'pasta',
          quantity: 2,
          modifiers: ['large', 'cheese'],
          addOns: ['meatball'],
          addOnModifiers: ['cheese'],
        },
      ]);

      await consume('o1', true);

      expect(await levelOf('noodle')).toBe(700);
      expect(await levelOf('parmesan')).toBe(60);

      await restore('o1');

      expect(await levelOf('noodle')).toBe(1000);
      expect(await levelOf('parmesan')).toBe(100);
    });

    it('快照的目錄選項 id 經本店覆寫列找食譜與剩餘數量，覆寫列 id 與目錄 id 不同也一樣', async () => {
      await addItem('pasta');
      await addModifier('cheese', { remaining: 5, rowId: 'cheese-row' });
      await addIngredient('parmesan', '100');
      await addModifierRecipe('cheese-row', { parmesan: '10' });
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org-b', 'b', 'b', now(), 'TW', '桃園市', '大園區', '中正東路一段');
         insert into menu (id, organization_id, name) values ('menu-b', 'org-b', '{"zh-TW":"菜單"}');
         insert into modifier (id, menu_id, catalog_modifier_id, modifier_group_id, display_name, inventory_level)
           values ('cheese-b', 'menu-b', 'cheese', 'group', '{"zh-TW":"cheese"}', '{"value":5}');`,
      );
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 2, modifiers: ['cheese'] },
      ]);

      await consume('o1', true);

      expect(await levelOf('parmesan')).toBe(80);
      expect(await modifierRemainingOf('cheese-row')).toBe(3);
      expect(await modifierRemainingOf('cheese-b')).toBe(5);
      const {
        rows: [held],
      } = await client.query<{ held_modifier_stock: unknown }>(
        `select held_modifier_stock from "order" where id = 'o1'`,
      );
      expect(held.held_modifier_stock).toEqual({ 'cheese-row': 2 });

      await restore('o1');

      expect(await levelOf('parmesan')).toBe(100);
      expect(await modifierRemainingOf('cheese-row')).toBe(5);
    });

    it('覆寫列 id 與目錄 id 不同時，選項剩餘數量不夠仍以目錄 id 指出選項', async () => {
      await addItem('pasta');
      await addModifier('cheese', { remaining: 1, rowId: 'cheese-row' });
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 2, modifiers: ['cheese'] },
      ]);

      await expect(consume('o1', true)).rejects.toEqual(
        new InsufficientStockError({ modifierId: 'cheese' }),
      );
      expect(await modifierRemainingOf('cheese-row')).toBe(1);
    });

    it('沒有食譜的選項不扣庫存', async () => {
      await addItem('pasta');
      await addModifier('large');
      await addIngredient('noodle', '1000');
      await addRecipe('pasta', { noodle: '100' });
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 1, modifiers: ['large'] },
      ]);

      await consume('o1', true);

      expect(await levelOf('noodle')).toBe(900);
    });

    it('選項的食材不夠時照樣建單並扣成負數', async () => {
      await addItem('pasta');
      await addModifier('cheese');
      await addIngredient('parmesan', '15');
      await addModifierRecipe('cheese', { parmesan: '10' });
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 2, modifiers: ['cheese'] },
      ]);

      await consume('o1', true);

      expect(await levelOf('parmesan')).toBe(-5);
    });
  });

  describe('MenuStockService.sync', () => {
    it('選項剩餘數量為 0 時自動售完，補回後自動恢復，店員手動售完的不動', async () => {
      await addModifier('cheese', { remaining: 0 });
      await addModifier('basil', { availability: 'SoldOut', remaining: 3 });
      await addModifier('ham', { remaining: 2 });

      await expect(menuStock.sync(ORG)).resolves.toBe(true);
      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });
      expect(await modifierAvailabilityOf('basil')).toEqual({
        auto_sold_out: false,
        availability: 'SoldOut',
      });
      expect(await modifierAvailabilityOf('ham')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });

      await client.query(
        `update modifier set inventory_level = '{"value":4}' where id = 'cheese'`,
      );
      await expect(menuStock.sync(ORG)).resolves.toBe(true);
      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });

    it('剩餘數量為 0 時自動售完，食材不夠一份不會售完', async () => {
      await addItem('latte');
      await addItem('cake', { remaining: 0 });
      await addItem('tea');
      await addIngredient('milk', '100');
      await addRecipe('latte', { milk: '200' });

      await expect(menuStock.sync(ORG)).resolves.toBe(true);

      expect(await availabilityOf('latte')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });
      expect(await availabilityOf('tea')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });

    it('之前因缺料自動售完的恢復供應，店員手動售完的不動', async () => {
      await addItem('latte', { autoSoldOut: true, availability: 'SoldOut' });
      await addItem('mocha', { availability: 'SoldOut' });
      await addIngredient('milk', '0');
      await addRecipe('latte', { milk: '200' });
      await addRecipe('mocha', { milk: '200' });

      await menuStock.sync(ORG);

      expect(await availabilityOf('latte')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
      expect(await availabilityOf('mocha')).toEqual({
        auto_sold_out: false,
        availability: 'SoldOut',
      });
    });

    it('狀態沒變時不改資料也不通知', async () => {
      await addItem('latte');
      await addIngredient('milk', '1000');
      await addRecipe('latte', { milk: '200' });
      const emit = vi.spyOn(eventEmitter, 'emit');

      await menuStock.refresh(ORG);

      expect(emit).not.toHaveBeenCalled();
      emit.mockRestore();
    });

    it('有變動時通知前台重新載入菜單', async () => {
      await addItem('cake', { remaining: 0 });
      const emit = vi.spyOn(eventEmitter, 'emit');

      await menuStock.refresh(ORG);

      expect(emit).toHaveBeenCalledWith(MENU_UPDATED_EVENT, {
        organizationId: ORG,
      });
      emit.mockRestore();
    });

    it('剩餘數量不到一份也算售完', async () => {
      await addItem('cake', { remaining: 0.5 });

      await menuStock.sync(ORG);

      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });
    });

    it('賣到剩餘數量為 0 後自動售完，取消訂單還回來後自動恢復', async () => {
      await addItem('cake', { remaining: 1 });
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 1 }]);

      await consume('o1', true);
      await menuStock.sync(ORG);
      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });

      await restore('o1');
      await menuStock.sync(ORG);
      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });
  });

  describe('MenuStockService.sync 選項', () => {
    it('選項食譜的食材不夠一份時不會售完，也不通知前台', async () => {
      await addModifier('cheese');
      await addIngredient('cheddar', '10');
      await addModifierRecipe('cheese', { cheddar: '20' });
      const emit = vi.spyOn(eventEmitter, 'emit');

      await menuStock.refresh(ORG);

      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
      expect(emit).not.toHaveBeenCalled();
      emit.mockRestore();
    });

    it('之前因缺料自動售完的選項恢復供應，店員手動售完的不動', async () => {
      await addModifier('cheese', {
        autoSoldOut: true,
        availability: 'SoldOut',
      });
      await addModifier('bacon', { availability: 'SoldOut' });
      await addIngredient('cheddar', '0');
      await addModifierRecipe('cheese', { cheddar: '20' });
      await addModifierRecipe('bacon', { cheddar: '20' });

      await expect(menuStock.sync(ORG)).resolves.toBe(true);

      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
      expect(await modifierAvailabilityOf('bacon')).toEqual({
        auto_sold_out: false,
        availability: 'SoldOut',
      });
    });

    it('食譜解除綁定後，系統自動售完的選項恢復供應', async () => {
      await addModifier('cheese', {
        autoSoldOut: true,
        availability: 'SoldOut',
      });

      await expect(menuStock.sync(ORG)).resolves.toBe(true);

      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });

    it('食材不夠時店員手動售完的選項不算自動售完', async () => {
      await addModifier('cheese', { availability: 'SoldOut' });
      await addIngredient('cheddar', '0');
      await addModifierRecipe('cheese', { cheddar: '20' });

      await expect(menuStock.sync(ORG)).resolves.toBe(false);

      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'SoldOut',
      });
    });
  });

  describe('keepAutoSoldOut 選項', () => {
    const save = (availability: 'InStock' | 'SoldOut') =>
      db
        .update(modifier)
        .set({ availability, ...keepAutoSoldOut(availability, modifier) })
        .where(eq(modifier.id, 'cheese'));

    beforeEach(async () => {
      await addModifier('cheese', {
        autoSoldOut: true,
        availability: 'SoldOut',
      });
    });

    it('送出與目前相同的供應狀態時保留自動售完', async () => {
      await save('SoldOut');

      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });
    });

    it('店員改了供應狀態就不再算自動售完', async () => {
      await save('InStock');

      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });
  });

  describe('keepAutoSoldOut', () => {
    const save = (availability?: 'InStock' | 'SoldOut') =>
      db
        .update(offer)
        .set({
          ...(availability && { availability }),
          ...keepAutoSoldOut(availability, offer),
          price: '120',
        })
        .where(eq(offer.menuItemId, 'cake'));

    beforeEach(async () => {
      await addItem('cake', { autoSoldOut: true, availability: 'SoldOut' });
    });

    it('送出與目前相同的供應狀態時保留自動售完', async () => {
      await save('SoldOut');

      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });
    });

    it('店員改了供應狀態就不再算自動售完', async () => {
      await save('InStock');

      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });

    it('沒有送供應狀態時不動', async () => {
      await save();

      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: true,
        availability: 'SoldOut',
      });
    });
  });

  describe('每日限量', () => {
    const today = defaultBusinessDay.of(Date.now());
    const yesterday = defaultBusinessDay.of(Date.now() - DAY_MS);

    const setDailyLimit = (
      menuItemId: string,
      dailyLimit: number,
      resetOn: string | null,
    ) =>
      client.query(
        `update offer set daily_limit = $2, daily_limit_reset_on = $3 where menu_item_id = $1`,
        [menuItemId, dailyLimit, resetOn],
      );

    const resetOnOf = async (menuItemId: string) => {
      const {
        rows: [row],
      } = await client.query<{ reset_on: string | null }>(
        `select daily_limit_reset_on::text as reset_on from offer where menu_item_id = $1`,
        [menuItemId],
      );
      return row.reset_on;
    };

    const moveOrderToYesterday = (orderId: string) =>
      client.query(
        `update "order" set created_at = created_at - interval '1 day' where id = $1`,
        [orderId],
      );

    it('只恢復上次恢復早於今日營業日的定價，並讓自動售完的恢復供應、店員手動售完的不動', async () => {
      await addItem('cake', {
        autoSoldOut: true,
        availability: 'SoldOut',
        remaining: 0,
      });
      await addItem('pie', { availability: 'SoldOut', remaining: 0 });
      await addItem('tart', { remaining: 2 });
      await addItem('cookie', { remaining: 0 });
      await setDailyLimit('cake', 10, yesterday);
      await setDailyLimit('pie', 5, null);
      await setDailyLimit('tart', 8, today);
      const emit = vi.spyOn(eventEmitter, 'emit');

      await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(1);

      expect(await remainingOf('cake')).toBe(10);
      expect(await remainingOf('pie')).toBe(5);
      expect(await remainingOf('tart')).toBe(2);
      expect(await remainingOf('cookie')).toBe(0);
      expect(await resetOnOf('cake')).toBe(today);
      expect(await resetOnOf('pie')).toBe(today);
      expect(await availabilityOf('cake')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
      expect(await availabilityOf('pie')).toEqual({
        auto_sold_out: false,
        availability: 'SoldOut',
      });
      expect(emit).toHaveBeenCalledWith(MENU_UPDATED_EVENT, {
        organizationId: ORG,
      });

      emit.mockClear();
      await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(0);
      expect(emit).not.toHaveBeenCalled();
      emit.mockRestore();
    });

    it('恢復時保留剩餘數量的單位', async () => {
      await addItem('cake');
      await client.query(
        `update offer set inventory_level = '{"unitText":"片","value":1}' where menu_item_id = 'cake'`,
      );
      await setDailyLimit('cake', 6, yesterday);

      await menuStock.resetDailyLimits();

      const {
        rows: [row],
      } = await client.query<{ inventory_level: unknown }>(
        `select inventory_level from offer where menu_item_id = 'cake'`,
      );
      expect(row.inventory_level).toEqual({ unitText: '片', value: 6 });
    });

    it('排程逐間恢復，一間門市失敗時記錄錯誤並繼續恢復其他門市', async () => {
      await addItem('cake', { remaining: 0 });
      await setDailyLimit('cake', 4, yesterday);
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org-b', 'biru-b', 'biru-b', now(), 'TW', '桃園市', '大園區', '中正東路一段');
         insert into menu (id, organization_id, name) values ('menu-b', 'org-b', '{"zh-TW":"菜單"}');
         insert into menu_item (id, menu_id, name) values ('pie', 'menu-b', '{"zh-TW":"pie"}');
         insert into offer (id, menu_item_id, price, inventory_level) values ('pie-offer', 'pie', 100, '{"value":0}');`,
      );
      await setDailyLimit('pie', 6, yesterday);
      const transaction = vi
        .spyOn(db, 'transaction')
        .mockRejectedValueOnce(new Error('lock timeout'));
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(menuStock.resetDailyLimits()).resolves.toBe(1);

      expect(await remainingOf('cake')).toBe(0);
      expect(await remainingOf('pie')).toBe(6);
      expect(logged).toHaveBeenCalledWith(
        `Failed to reset daily limits of organization ${ORG}`,
        expect.any(Error),
      );
      transaction.mockRestore();
      logged.mockRestore();
    });

    it('依門市營業時間換日：07:00 開店、22:00 打烊的門市在 02:30 後就恢復', async () => {
      await client.query(
        `update organization set opening_hours = 'Mo-Su 07:00-22:00' where id = $1`,
        [ORG],
      );
      await addItem('cake', { remaining: 0 });
      await setDailyLimit('cake', 4, '2026-08-31');
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-09-01T02:00:00+08:00'));
        await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(0);

        vi.setSystemTime(new Date('2026-09-01T03:00:00+08:00'));
        await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(1);
      } finally {
        vi.useRealTimers();
      }

      expect(await remainingOf('cake')).toBe(4);
      expect(await resetOnOf('cake')).toBe('2026-09-01');
    });

    it('特殊營業時間提早打烊時，換日點跟著提早', async () => {
      await client.query(
        `update organization set opening_hours = 'Mo-Su 07:00-22:00' where id = $1`,
        [ORG],
      );
      await client.query(
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours)
         values ('typhoon', $1, '2026-08-31', '2026-08-31', 'Mo-Su 07:00-12:00')`,
        [ORG],
      );
      await addItem('cake', { remaining: 0 });
      await setDailyLimit('cake', 4, '2026-08-31');
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-08-31T21:00:00+08:00'));
        await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(0);

        vi.setSystemTime(new Date('2026-08-31T22:00:00+08:00'));
        await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(1);
      } finally {
        vi.useRealTimers();
      }

      expect(await resetOnOf('cake')).toBe('2026-09-01');
    });

    it('門市沒有每日限量時不讀營業時間', async () => {
      await addItem('cake', { remaining: 0 });
      const select = vi.spyOn(db, 'select');

      await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(0);

      expect(select).toHaveBeenCalledTimes(2);
      select.mockRestore();
    });

    it('門市沒有待恢復的定價時不開交易', async () => {
      await addItem('cake', { remaining: 0 });
      await setDailyLimit('cake', 3, today);
      const transaction = vi.spyOn(db, 'transaction');

      await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(0);

      expect(transaction).not.toHaveBeenCalled();
      transaction.mockRestore();
    });

    it('前一個營業日的訂單取消時不加回每日限量，非每日限量的照常加回', async () => {
      await addItem('cake', { remaining: 5 });
      await addItem('cream', { remaining: 5 });
      await setDailyLimit('cake', 5, today);
      await addOrder('o1', [
        { menuItemId: 'cake', quantity: 2, addOns: ['cream'] },
      ]);
      await consume('o1', true);
      await moveOrderToYesterday('o1');

      await expect(restore('o1')).resolves.toBe(true);

      expect(await remainingOf('cake')).toBe(3);
      expect(await remainingOf('cream')).toBe(5);
    });

    it('同一營業日的訂單取消時加回每日限量', async () => {
      await addItem('cake', { remaining: 5 });
      await setDailyLimit('cake', 5, today);
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 2 }]);
      await consume('o1', true);

      await restore('o1');

      expect(await remainingOf('cake')).toBe(5);
    });

    it('設定每日限量時扣掉今日營業日已保留的份數，不算前一天的', async () => {
      await addItem('cake', { remaining: 20 });
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 3 }]);
      await addOrder('o2', [{ menuItemId: 'cake', quantity: 4 }]);
      await consume('o1', true);
      await consume('o2', true);
      await moveOrderToYesterday('o2');

      const changes = await db.transaction((tx) =>
        dailyLimitChanges(tx, ORG, 'cake-offer', {
          dailyLimit: 10,
          inventoryLevel: undefined,
        }),
      );

      expect(changes).toEqual({
        dailyLimit: 10,
        dailyLimitResetOn: today,
        inventoryLevel: { value: 7 },
      });
    });

    it('設定的每日限量不到今日已賣時剩餘為 0，限量沒變或清空時不重算', async () => {
      await addItem('cake', { remaining: 5 });
      await addOrder('o1', [{ menuItemId: 'cake', quantity: 3 }]);
      await consume('o1', true);

      await expect(
        db.transaction((tx) =>
          dailyLimitChanges(tx, ORG, 'cake-offer', { dailyLimit: 2 }),
        ),
      ).resolves.toMatchObject({ inventoryLevel: { value: 0 } });

      await setDailyLimit('cake', 2, today);
      await expect(
        db.transaction((tx) =>
          dailyLimitChanges(tx, ORG, 'cake-offer', { dailyLimit: 2 }),
        ),
      ).resolves.toEqual({});
      await expect(
        db.transaction((tx) =>
          dailyLimitChanges(tx, ORG, 'cake-offer', { dailyLimit: null }),
        ),
      ).resolves.toEqual({ dailyLimit: null, dailyLimitResetOn: null });
    });

    it('選項的每日限量：每日恢復並讓自動售完的恢復供應', async () => {
      await addModifier('cheese', {
        autoSoldOut: true,
        availability: 'SoldOut',
        remaining: 0,
      });
      await client.query(
        `update modifier set daily_limit = 6, daily_limit_reset_on = $1 where id = 'cheese'`,
        [yesterday],
      );

      await expect(menuStock.resetDailyLimits(ORG)).resolves.toBe(1);
      await expect(menuStock.resetDailyLimits()).resolves.toBe(0);

      expect(await modifierRemainingOf('cheese')).toBe(6);
      expect(await modifierAvailabilityOf('cheese')).toEqual({
        auto_sold_out: false,
        availability: 'InStock',
      });
    });

    it('選項的每日限量：前一個營業日的訂單取消時不加回，同一營業日的加回', async () => {
      await addItem('pasta');
      await addModifier('cheese', { remaining: 6 });
      await client.query(
        `update modifier set daily_limit = 6, daily_limit_reset_on = $1 where id = 'cheese'`,
        [today],
      );
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 2, modifiers: ['cheese'] },
      ]);
      await addOrder('o2', [
        { menuItemId: 'pasta', quantity: 1, modifiers: ['cheese'] },
      ]);
      await consume('o1', true);
      await consume('o2', true);
      await moveOrderToYesterday('o1');

      await restore('o1');
      expect(await modifierRemainingOf('cheese')).toBe(3);
      await restore('o2');
      expect(await modifierRemainingOf('cheese')).toBe(4);
    });

    it('選項設定每日限量時扣掉今日營業日已保留的份數', async () => {
      await addItem('pasta');
      await addModifier('cheese', { remaining: 20 });
      await addOrder('o1', [
        { menuItemId: 'pasta', quantity: 3, modifiers: ['cheese'] },
      ]);
      await consume('o1', true);

      await expect(
        db.transaction((tx) =>
          dailyLimitChanges(
            tx,
            ORG,
            'cheese',
            { dailyLimit: 10, inventoryLevel: undefined },
            'modifier',
          ),
        ),
      ).resolves.toEqual({
        dailyLimit: 10,
        dailyLimitResetOn: today,
        inventoryLevel: { value: 7 },
      });
    });

    it('新建的定價設定每日限量時剩餘就是限量', async () => {
      await expect(
        dailyLimitChanges(db, ORG, undefined, {
          dailyLimit: 4,
          inventoryLevel: { unitText: '份', value: 1 },
        }),
      ).resolves.toEqual({
        dailyLimit: 4,
        dailyLimitResetOn: today,
        inventoryLevel: { unitText: '份', value: 4 },
      });
    });
  });

  it('批次還原前依 id 順序鎖住所有訂單扣過的定價', async () => {
    await addItem('cake', { remaining: 5 });
    await addItem('cream', { remaining: 5 });
    await addOrder('o1', [{ menuItemId: 'cream', quantity: 1 }]);
    await addOrder('o2', [{ menuItemId: 'cake', quantity: 1 }]);
    await consume('o1', true);
    await consume('o2', true);

    await db.transaction(async (tx) => {
      await service.lockHeldStock(['o1', 'o2'], tx);
      await service.restoreAll('o1', tx);
      await service.restoreAll('o2', tx);
    });

    expect(await remainingOf('cake')).toBe(5);
    expect(await remainingOf('cream')).toBe(5);
  });

  it('批次還原前也鎖住所有訂單扣過的選項', async () => {
    await addItem('pasta');
    await addModifier('cheese', { remaining: 5 });
    await addOrder('o1', [
      { menuItemId: 'pasta', quantity: 1, modifiers: ['cheese'] },
    ]);
    await addOrder('o2', [
      { menuItemId: 'pasta', quantity: 2, modifiers: ['cheese'] },
    ]);
    await consume('o1', true);
    await consume('o2', true);

    await db.transaction(async (tx) => {
      await service.lockHeldStock(['o1', 'o2'], tx);
      await service.restoreAll('o1', tx);
      await service.restoreAll('o2', tx);
    });

    expect(await modifierRemainingOf('cheese')).toBe(5);
  });

  it('沒有採購權限時依單位成本排序異動回 403 forbidden', async () => {
    await expect(
      service.findAll('cake', { sortBy: 'unitCost' }, false),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
  });

  describe('今日批數建議', () => {
    const at = (time: string) => new Date(`${time}+08:00`);
    const SAMPLE_DAYS = [
      '2026-11-04',
      '2026-11-11',
      '2026-11-18',
      '2026-11-25',
    ];

    beforeEach(async () => {
      await db.insert(recipe).values({
        id: 'syrupRecipe',
        name: { 'zh-TW': '糖漿' },
        organizationId: ORG,
        recipeYieldQuantity: '100',
        recipeYieldUnitCode: 'MLT',
      });
      const created = at('2026-11-01T00:00:00');
      await db.insert(ingredient).values(
        [
          { id: 'syrup', inventoryLevel: '50', recipeId: 'syrupRecipe' },
          { id: 'base', recipeId: 'syrupRecipe' },
          { id: 'idle', recipeId: 'syrupRecipe' },
          { id: 'ice', recipeId: 'syrupRecipe', unlimitedStock: true },
          { id: 'sugar' },
        ].map((row) => ({
          name: { 'zh-TW': row.id },
          organizationId: ORG,
          unitCode: 'MLT' as const,
          createdAt: created,
          ...row,
        })),
      );
      await addOrder('o1', []);
    });

    const addTransaction = (
      ingredientId: string,
      quantity: string,
      createdAt: Date,
      source: Partial<typeof inventoryTransaction.$inferInsert> = {},
    ) =>
      db.insert(inventoryTransaction).values({
        id: `${ingredientId}-${createdAt.toISOString()}-${quantity}`,
        ingredientId,
        organizationId: ORG,
        quantity,
        createdAt,
        ...source,
      });

    const suggestions = async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(at('2026-12-02T12:00:00'));
        return await service.findBatchSuggestions(ORG);
      } finally {
        vi.useRealTimers();
      }
    };

    it('只列有食譜且非無限庫存的食材', async () => {
      expect(
        (await suggestions()).map(({ ingredientId }) => ingredientId),
      ).toEqual(['base', 'idle', 'syrup']);
    });

    it('計入訂單消耗，盤點、報廢與自己產出的批次不計，今天的已用量從營業日開始算', async () => {
      for (const day of SAMPLE_DAYS) {
        await addTransaction('syrup', '-300', at(`${day}T10:00:00`), {
          orderId: 'o1',
        });
        await addTransaction('syrup', '-500', at(`${day}T11:00:00`));
        await addTransaction('syrup', '-200', at(`${day}T12:00:00`), {
          wasteReason: 'expired',
        });
        await addTransaction('syrup', '1000', at(`${day}T13:00:00`), {
          productionBatchId: `batch-${day}`,
        });
      }
      await addTransaction('syrup', '-50', at('2026-12-02T03:00:00'), {
        orderId: 'o1',
      });
      await addTransaction('syrup', '-100', at('2026-12-02T09:00:00'), {
        orderId: 'o1',
      });

      expect(
        (await suggestions()).find(
          ({ ingredientId }) => ingredientId === 'syrup',
        ),
      ).toEqual({
        ingredientId: 'syrup',
        name: { 'zh-TW': 'syrup' },
        unitCode: 'MLT',
        inventoryLevel: '50.000',
        typicalUsage: 300,
        sampleDays: 4,
        usedToday: 100,
        expiredQuantity: 0,
        yieldQuantity: 100,
        dailyLimitCap: null,
        suggestedBatches: 2,
        reason: null,
      });
    });

    it('計入被其他批次當原料扣掉的量', async () => {
      for (const day of SAMPLE_DAYS)
        await addTransaction('base', '-40', at(`${day}T10:00:00`), {
          productionBatchId: `batch-${day}`,
        });
      await addTransaction('base', '-15', at('2026-12-02T10:00:00'), {
        productionBatchId: 'batch-today',
      });

      expect(
        (await suggestions()).find(
          ({ ingredientId }) => ingredientId === 'base',
        ),
      ).toMatchObject({ typicalUsage: 40, usedToday: 15, suggestedBatches: 1 });
    });

    it('已過到期日還沒報廢的批次不計入可用庫存，今天到期的仍可用', async () => {
      for (const day of SAMPLE_DAYS)
        await addTransaction('syrup', '-150', at(`${day}T10:00:00`), {
          orderId: 'o1',
        });
      await db.insert(inventoryLot).values(
        [
          { id: 'expired', expiresOn: '2026-12-01', remaining: '10' },
          { id: 'used-up', expiresOn: '2026-11-30', remaining: '0' },
          { id: 'today', expiresOn: '2026-12-02', remaining: '20' },
          { id: 'no-expiry', expiresOn: null, remaining: '20' },
        ].map((lot) => ({
          ...lot,
          ingredientId: 'syrup',
          organizationId: ORG,
          quantity: lot.remaining,
        })),
      );

      expect(
        (await suggestions()).find(
          ({ ingredientId }) => ingredientId === 'syrup',
        ),
      ).toMatchObject({
        inventoryLevel: '50.000',
        expiredQuantity: 10,
        suggestedBatches: 2,
      });
    });

    describe('每日限量品項的上限', () => {
      const syrupOf = async () =>
        (await suggestions()).find(
          ({ ingredientId }) => ingredientId === 'syrup',
        );

      beforeEach(async () => {
        for (const day of SAMPLE_DAYS)
          await addTransaction('syrup', '-300', at(`${day}T10:00:00`), {
            orderId: 'o1',
          });
        await addItem('pudding', { remaining: 4 });
        await addRecipe('pudding', { syrup: '60' }, 2);
        await client.query(
          `update offer set daily_limit = 10, daily_limit_reset_on = '2026-12-02' where menu_item_id = 'pudding'`,
        );
      });

      it('只被每日限量品項用到時，剩餘需求以今日剩餘份數 × 每份用量為上限', async () => {
        expect(await syrupOf()).toMatchObject({
          typicalUsage: 300,
          dailyLimitCap: 120,
          suggestedBatches: 1,
        });
      });

      it('今天還沒恢復限量時以每日限量計算', async () => {
        await client.query(
          `update offer set daily_limit_reset_on = '2026-12-01' where menu_item_id = 'pudding'`,
        );

        expect(await syrupOf()).toMatchObject({
          dailyLimitCap: 300,
          suggestedBatches: 3,
        });
      });

      it('也被客製選項的食譜用到時沒有上限', async () => {
        await addModifier('extra');
        await addModifierRecipe('extra', { syrup: '10' });

        expect(await syrupOf()).toMatchObject({
          dailyLimitCap: null,
          suggestedBatches: 3,
        });
      });

      it('也被其他半成品的食譜用到時沒有上限', async () => {
        await db.insert(recipe).values({
          id: 'creamRecipe',
          name: { 'zh-TW': '奶霜' },
          organizationId: ORG,
        });
        await db.insert(recipeIngredient).values({
          id: 'cream-syrup',
          recipeId: 'creamRecipe',
          ingredientId: 'syrup',
          requiredQuantity: '5',
        });
        await db.insert(ingredient).values({
          id: 'cream',
          name: { 'zh-TW': 'cream' },
          organizationId: ORG,
          unitCode: 'MLT',
          recipeId: 'creamRecipe',
        });

        expect(await syrupOf()).toMatchObject({ dailyLimitCap: null });
      });
    });

    it('沒有任何異動時用量為 0', async () => {
      expect(
        (await suggestions()).find(
          ({ ingredientId }) => ingredientId === 'idle',
        ),
      ).toMatchObject({
        typicalUsage: 0,
        sampleDays: 4,
        usedToday: 0,
        suggestedBatches: 0,
        reason: null,
      });
    });
  });
});
