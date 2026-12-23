import type { PGlite } from '@electric-sql/pglite';
import { NotFoundException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';

describe('食材報價變動的成本影響', () => {
  let client: PGlite;
  let history: IngredientPriceHistoryService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    history = new IngredientPriceHistoryService(db as unknown as DrizzleDB);
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
        values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into supplier (id, organization_id, name, uniform_invoice) values
        ('invoiced', 'org', '有發票', true),
        ('receipt', 'org', '收據', false);
      insert into recipe (id, organization_id, name, recipe_yield, recipe_yield_quantity, recipe_yield_unit_code)
        values ('syrup-recipe', 'org', '{"zh-TW":"奶糖漿"}', 1, 1000, 'MLT');
      insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code, supplier_id, recipe_id) values
        ('milk', 'org', '{"zh-TW":"牛奶"}', 'MLT', 120, 1000, 'MLT', 'receipt', null),
        ('sugar', 'org', '{"zh-TW":"糖"}', 'GRM', 50, 1000, 'GRM', null, null),
        ('beans', 'org', '{"zh-TW":"咖啡豆"}', 'GRM', 1050, 1000, 'GRM', 'invoiced', null),
        ('syrup', 'org', '{"zh-TW":"奶糖漿"}', 'MLT', null, null, null, null, 'syrup-recipe');
      insert into ingredient_price_history (id, ingredient_id, price, eligible_quantity, eligible_quantity_unit_code, supplier_id, created_at) values
        ('milk-1', 'milk', 100, 1000, 'MLT', 'receipt', '2026-01-01'),
        ('milk-2', 'milk', 120, 1000, 'MLT', 'receipt', '2026-02-01'),
        ('beans-1', 'beans', 840, 1000, 'GRM', 'receipt', '2026-01-01'),
        ('beans-2', 'beans', 1050, 1000, 'GRM', 'invoiced', '2026-02-01');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_item (id, name) values
        ('latte', '{"zh-TW":"拿鐵"}'),
        ('sweet', '{"zh-TW":"奶糖拿鐵"}'),
        ('tea', '{"zh-TW":"紅茶"}');
      insert into menu_item (id, menu_id, catalog_item_id) values
        ('latte', 'menu', 'latte'),
        ('sweet', 'menu', 'sweet'),
        ('tea', 'menu', 'tea');
      insert into offer (id, menu_item_id, price) values
        ('latte-offer', 'latte', 105),
        ('sweet-offer', 'sweet', 126),
        ('tea-offer', 'tea', 63);
      insert into catalog_modifier_group (id, display_name) values ('extras', '{"zh-TW":"加料"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment) values ('extra-milk', 'extras', '{"zh-TW":"加奶"}', 21);
      insert into modifier (id, menu_id, catalog_modifier_id, price_adjustment) values ('extra-milk', 'menu', 'extra-milk', 21);
      insert into recipe (id, organization_id, menu_item_id, modifier_id, name, recipe_yield) values
        ('latte-recipe', 'org', 'latte', null, '{"zh-TW":"拿鐵"}', 1),
        ('sweet-recipe', 'org', 'sweet', null, '{"zh-TW":"奶糖拿鐵"}', 1),
        ('tea-recipe', 'org', 'tea', null, '{"zh-TW":"紅茶"}', 1),
        ('extra-milk-recipe', 'org', null, 'extra-milk', '{"zh-TW":"加奶"}', 1);
      insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
        ('syrup-milk', 'syrup-recipe', 'milk', 500),
        ('syrup-sugar', 'syrup-recipe', 'sugar', 500),
        ('latte-milk', 'latte-recipe', 'milk', 200),
        ('latte-beans', 'latte-recipe', 'beans', 20),
        ('sweet-syrup', 'sweet-recipe', 'syrup', 100),
        ('tea-sugar', 'tea-recipe', 'sugar', 10),
        ('extra-milk-milk', 'extra-milk-recipe', 'milk', 50);
    `);
    // 品項與選項名稱讀品牌目錄
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('列出直接、經自製食材與客製選項用到它的項目，試算前後成本與成本率', async () => {
    expect(await history.impact('milk', 'milk-2')).toEqual({
      historyId: 'milk-2',
      previousHistoryId: 'milk-1',
      currency: 'TWD',
      unitPriceBefore: 0.1,
      unitPriceAfter: 0.12,
      changeRate: 0.2,
      items: [
        {
          type: 'menuItem',
          id: 'latte',
          name: { 'zh-TW': '拿鐵' },
          menuId: 'menu',
          menuName: { 'zh-TW': '菜單' },
          price: 105,
          costBefore: 40,
          costAfter: 44,
          costRateBefore: 0.4,
          costRateAfter: 0.44,
        },
        {
          type: 'menuItem',
          id: 'sweet',
          name: { 'zh-TW': '奶糖拿鐵' },
          menuId: 'menu',
          menuName: { 'zh-TW': '菜單' },
          price: 126,
          costBefore: 7.5,
          costAfter: 8.5,
          costRateBefore: 0.0625,
          costRateAfter: 0.0708,
        },
        {
          type: 'modifier',
          id: 'extra-milk',
          name: { 'zh-TW': '加奶' },
          menuId: 'menu',
          menuName: { 'zh-TW': '菜單' },
          price: 21,
          costBefore: 5,
          costAfter: 6,
          costRateBefore: 0.25,
          costRateAfter: 0.3,
        },
      ],
    });
  });

  it('第一筆報價沒有變動前的數字', async () => {
    const impact = await history.impact('milk', 'milk-1');

    expect(impact).toMatchObject({
      previousHistoryId: null,
      unitPriceBefore: null,
      unitPriceAfter: 0.1,
      changeRate: null,
    });
    expect(impact.items[0]).toMatchObject({
      id: 'latte',
      costBefore: null,
      costAfter: 40,
      costRateBefore: null,
      costRateAfter: 0.4,
    });
  });

  it('依各筆報價的供應商是否開統一發票扣除進項稅額', async () => {
    const impact = await history.impact('beans', 'beans-2');

    expect(impact).toMatchObject({
      unitPriceBefore: 0.84,
      unitPriceAfter: 1.05,
      changeRate: 0.25,
    });
    expect(impact.items).toEqual([
      expect.objectContaining({
        id: 'latte',
        costBefore: 40.8,
        costAfter: 44,
      }),
    ]);
  });

  it('名稱取目錄品項與目錄選項', async () => {
    await client.exec(
      `update catalog_item set name = '{"zh-TW":"經典拿鐵"}' where id = 'latte';
       update catalog_modifier set display_name = '{"zh-TW":"多加牛奶"}' where id = 'extra-milk'`,
    );

    expect(
      (await history.impact('milk', 'milk-2')).items.map(({ id, name }) => [
        id,
        name,
      ]),
    ).toEqual([
      ['latte', { 'zh-TW': '經典拿鐵' }],
      ['sweet', { 'zh-TW': '奶糖拿鐵' }],
      ['extra-milk', { 'zh-TW': '多加牛奶' }],
    ]);
  });

  it('報價紀錄不屬於這項食材時回 404', async () => {
    await expect(history.impact('milk', 'beans-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(history.impact('milk', 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
