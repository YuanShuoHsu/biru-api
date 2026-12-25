import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { RecipePdfService } from './recipe-pdf.service.js';
import { RecipesService } from './recipes.service.js';

const ORG = 'org';

describe('RecipesService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: RecipesService;
  const render = vi.fn<RecipePdfService['render']>(async () =>
    Buffer.from('pdf'),
  );

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new RecipesService(
      db as unknown as DrizzleDB,
      {
        render,
      } as unknown as RecipePdfService,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values(
      [
        { id: 'milk', name: { en: 'Whole Milk', 'zh-TW': '全脂牛奶' } },
        { id: 'beans', name: { en: 'Coffee Beans', 'zh-TW': '咖啡豆' } },
      ].map((row, index) => ({
        ...row,
        organizationId: ORG,
        sortOrder: index,
        unitCode: 'GRM' as const,
      })),
    );
    await client.exec(`
      insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
      insert into catalog_item (id, name) values
        ('latte-item', '{"zh-TW":"拿鐵"}'),
        ('tea-item', '{"zh-TW":"紅茶"}');
      insert into menu_item (id, menu_id, catalog_item_id) values
        ('latte-item', 'menu', 'latte-item'),
        ('tea-item', 'menu', 'tea-item');
    `);
    // 品項名稱讀品牌目錄
    await client.exec(
      `update catalog_item set name = '{"zh-TW":"錫蘭紅茶"}' where id = 'tea-item'`,
    );
    await db.insert(recipe).values([
      {
        id: 'latte',
        name: { en: 'Latte', 'zh-TW': '拿鐵' },
        organizationId: ORG,
        menuItemId: 'latte-item',
      },
      { id: 'mocha', name: { 'zh-TW': '摩卡' }, organizationId: ORG },
    ]);
    await db.insert(recipeIngredient).values([
      {
        id: 'a',
        recipeId: 'latte',
        ingredientId: 'milk',
        requiredQuantity: '200',
        sortOrder: 0,
      },
      {
        id: 'b',
        recipeId: 'latte',
        ingredientId: 'beans',
        requiredQuantity: '18',
        sortOrder: 1,
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const recipeIds = async (query: Parameters<RecipesService['findAll']>[1]) =>
    (await service.findAll(ORG, query)).data.map(({ id }) => id);

  const materialIds = async (
    query: Parameters<RecipesService['findAllIngredients']>[1],
  ) =>
    (await service.findAllIngredients('latte', query)).data.map(
      ({ ingredientId }) => ingredientId,
    );

  it('售價取上架列的 offer，沒有價格時回 null', async () => {
    try {
      await client.exec(
        `insert into offer (id, menu_item_id) values ('latte-offer', 'latte-item')`,
      );
      expect((await service.findOne('latte')).price).toBeNull();

      await client.exec(`update offer set price = 90 where id = 'latte-offer'`);
      expect((await service.findOne('latte')).price).toBe(90);
    } finally {
      await client.exec(`delete from offer where id = 'latte-offer'`);
    }
  });

  it('食譜 PDF 帶門市名稱、幣別與依排序的材料，沒有採購權限時不帶成本與單價', async () => {
    await service.pdf('latte', false, 'zh-TW');

    const [store, [latte], canReadPurchasing, lang] = render.mock.lastCall!;
    expect(store).toEqual({ name: 'Biru', currency: 'TWD' });
    expect(canReadPurchasing).toBe(false);
    expect(lang).toBe('zh-TW');
    expect(latte).toMatchObject({ id: 'latte', menuItemId: 'latte-item' });
    expect(latte).not.toHaveProperty('cost');
    expect(
      latte.recipeIngredients.map(({ ingredientId }) => ingredientId),
    ).toEqual(['milk', 'beans']);
    expect(latte.recipeIngredients[0]).not.toHaveProperty('unitPrice');
  });

  it('整本食譜 PDF 包含門市的每份食譜，有採購權限時帶成本', async () => {
    await service.bookPdf(ORG, true, 'en');

    const [, recipes, canReadPurchasing] = render.mock.lastCall!;
    expect(canReadPurchasing).toBe(true);
    expect(recipes.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['latte', 'mocha']),
    );
    const latte = recipes.find(({ id }) => id === 'latte')!;
    expect(latte).toHaveProperty('cost', null);
    expect(latte.recipeIngredients[0]).toHaveProperty('unitPrice', null);
  });

  it('找不到食譜時 PDF 回 404', async () => {
    await expect(service.pdf('missing', true, 'zh-TW')).rejects.toMatchObject({
      response: { code: 'recipeNotFound' },
    });
  });

  it('食譜名稱的快速搜尋與篩選不比對語系鍵', async () => {
    expect(await recipeIds({ quickFilterValue: 'zh' })).toEqual([]);
    expect(await recipeIds({ quickFilterValue: '摩卡' })).toEqual(['mocha']);
    expect(await recipeIds({ quickFilterValue: 'lat' })).toEqual(['latte']);
    expect(
      await recipeIds({
        filterField: 'name',
        filterOperator: 'equals',
        filterValue: 'Latte',
      }),
    ).toEqual(['latte']);
  });

  it('依是否綁定菜單品項篩選食譜', async () => {
    expect(await recipeIds({ hasMenuItem: false })).toEqual(['mocha']);
    expect(await recipeIds({ hasMenuItem: true })).toEqual(['latte']);
    expect(await recipeIds({})).toEqual(['latte', 'mocha']);
  });

  it('依客製選項取得綁定的食譜，沒綁的選項回 null', async () => {
    await client.exec(`
      insert into catalog_modifier_group (id, display_name) values ('milk-options', '{"zh-TW":"奶類"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values
        ('oat-milk', 'milk-options', '{"zh-TW":"燕麥奶"}'),
        ('no-milk', 'milk-options', '{"zh-TW":"不加奶"}');
      insert into modifier (id, menu_id, catalog_modifier_id) values
        ('oat-milk', 'menu', 'oat-milk'),
        ('no-milk', 'menu', 'no-milk');
    `);
    await db.insert(recipe).values({
      id: 'oat-milk-recipe',
      name: { 'zh-TW': '燕麥奶' },
      organizationId: ORG,
      modifierId: 'oat-milk',
    });

    expect(
      await service.findOneByCatalogModifier(ORG, 'oat-milk'),
    ).toMatchObject({
      id: 'oat-milk-recipe',
      modifierId: 'oat-milk',
    });
    expect(await service.findOneByCatalogModifier(ORG, 'no-milk')).toBeNull();
  });

  it('未綁定的食譜不含綁客製選項的食譜', async () => {
    await client.exec(`
      insert into catalog_modifier_group (id, display_name) values ('syrup-options', '{"zh-TW":"糖漿"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('vanilla', 'syrup-options', '{"zh-TW":"香草"}');
      insert into modifier (id, menu_id, catalog_modifier_id) values ('vanilla', 'menu', 'vanilla');
    `);
    await db.insert(recipe).values({
      id: 'vanilla-recipe',
      name: { 'zh-TW': '香草糖漿' },
      organizationId: ORG,
      modifierId: 'vanilla',
    });

    expect(await recipeIds({ hasMenuItem: false })).toEqual(['mocha']);
    expect(await recipeIds({ hasMenuItem: true })).toEqual(['latte']);
  });

  it('食譜材料名稱的快速搜尋與篩選不比對語系鍵', async () => {
    expect(await materialIds({ quickFilterValue: 'TW' })).toEqual([]);
    expect(await materialIds({ quickFilterValue: '咖啡' })).toEqual(['beans']);
    expect(
      await materialIds({
        filterField: 'ingredientName',
        filterOperator: 'contains',
        filterValue: 'en',
      }),
    ).toEqual([]);
    expect(
      await materialIds({
        filterField: 'ingredientName',
        filterOperator: 'startsWith',
        filterValue: 'whole',
      }),
    ).toEqual(['milk']);
  });

  it('建立食譜時寫入送出的欄位，指定不綁品項時不自動綁定', async () => {
    const created = await service.create(ORG, {
      menuItemId: null,
      name: { 'zh-TW': '焙茶拿鐵' },
      recipeInstructions: [{ 'zh-TW': '茶葉沖泡 3 分鐘' }],
      recipeYield: 2,
    });

    expect(created).toMatchObject({
      menuItemId: null,
      name: { 'zh-TW': '焙茶拿鐵' },
      organizationId: ORG,
      recipeInstructions: [{ 'zh-TW': '茶葉沖泡 3 分鐘' }],
      recipeYield: 2,
    });
  });

  it('建立食譜沒指定品項時依名稱綁定，找不到同名品項就不綁', async () => {
    const created = await service.create(ORG, {
      name: { 'zh-TW': '冷萃' },
    });

    expect(created.menuItemId).toBeNull();
  });

  it('更新食譜時只有帶名稱才依名稱綁定，只改步驟不會綁到同名品項', async () => {
    const name = { 'zh-TW': '錫蘭紅茶' };
    const { id } = await service.create(ORG, { menuItemId: null, name });
    const recipeInstructions = [{ 'zh-TW': '沖泡 3 分鐘' }];

    expect(await service.update(id, { recipeInstructions })).toMatchObject({
      menuItemId: null,
      recipeInstructions,
    });
    expect(await service.update(id, { name })).toMatchObject({
      menuItemId: 'tea-item',
    });

    await service.remove(id);
  });

  it('依名稱綁定與回應的品項名稱都看目錄品項，不看上架列舊的名稱', async () => {
    const byLegacyName = await service.create(ORG, {
      name: { 'zh-TW': '紅茶' },
    });
    expect(byLegacyName.menuItemId).toBeNull();

    const byCatalogName = await service.create(ORG, {
      name: { 'zh-TW': '錫蘭紅茶' },
    });
    expect(byCatalogName).toMatchObject({
      menuItemId: 'tea-item',
      menuItemName: { 'zh-TW': '錫蘭紅茶' },
    });
  });

  it('新增材料沒給排序時排在最後，給了就照給的；詳細資料帶出全部材料', async () => {
    const { id: recipeId } = await service.create(ORG, {
      menuItemId: null,
      name: { 'zh-TW': '黑糖拿鐵' },
    });
    const appended = await service.createIngredient(recipeId, {
      ingredientId: 'milk',
      requiredQuantity: '150',
    });
    const placed = await service.createIngredient(recipeId, {
      ingredientId: 'beans',
      requiredQuantity: '18',
      sortOrder: 5,
    });

    expect(appended).toMatchObject({
      ingredientId: 'milk',
      requiredQuantity: '150.000',
      sortOrder: 0,
    });
    expect(placed).toMatchObject({ ingredientId: 'beans', sortOrder: 5 });
    expect(
      (await service.findOne(recipeId)).recipeIngredients?.map(
        ({ ingredientId }) => ingredientId,
      ),
    ).toEqual(['milk', 'beans']);
  });

  it('材料列表與詳細資料依每個約重帶出約略個數，沒設定的食材為 null', async () => {
    const unitText = { 'zh-TW': '顆' };
    await db.insert(ingredient).values({
      id: 'egg',
      name: { 'zh-TW': '雞蛋' },
      organizationId: ORG,
      pieceUnitText: unitText,
      pieceWeight: '55',
      unitCode: 'GRM',
    });
    const { id: recipeId } = await service.create(ORG, {
      menuItemId: null,
      name: { 'zh-TW': '巴斯克蛋糕' },
    });
    const created = await service.createIngredient(recipeId, {
      ingredientId: 'egg',
      requiredQuantity: '160',
    });
    await service.createIngredient(recipeId, {
      ingredientId: 'milk',
      requiredQuantity: '150',
    });

    const approximatePieces = { count: 3, unitText };
    expect(created).toMatchObject({ approximatePieces });
    for (const materials of [
      (await service.findAllIngredients(recipeId, {}, false)).data,
      (await service.findOne(recipeId)).recipeIngredients,
    ])
      expect(materials).toMatchObject([
        { ingredientId: 'egg', approximatePieces },
        { ingredientId: 'milk', approximatePieces: null },
      ]);
  });

  it('空的更新不寫入，回傳現有的食譜與材料；找不到時回 404', async () => {
    const unchanged = await service.update('latte', {});
    expect(unchanged).toMatchObject({ id: 'latte', menuItemId: 'latte-item' });
    expect(unchanged).not.toHaveProperty('recipeIngredients');
    await expect(service.update('missing', {})).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      service.updateIngredient('latte', 'a', {}),
    ).resolves.toMatchObject({ id: 'a', ingredientId: 'milk' });
    await expect(
      service.updateIngredient('mocha', 'a', {}),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('沒有採購權限時依成本排序材料回 403 forbidden', async () => {
    await expect(
      service.findAllIngredients('recipe', { sortBy: 'cost' }, false),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
  });

  describe('原料寫入前食譜或食材被刪除', () => {
    beforeEach(async () => {
      await db.insert(recipe).values({
        id: 'gone-recipe',
        name: { 'zh-TW': '暫時' },
        organizationId: ORG,
      });
      await db.insert(ingredient).values({
        id: 'gone-ingredient',
        name: { 'zh-TW': '暫時食材' },
        organizationId: ORG,
        sortOrder: 9,
        unitCode: 'GRM',
      });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db.delete(recipe).where(eq(recipe.id, 'gone-recipe'));
      await db.delete(ingredient).where(eq(ingredient.id, 'gone-ingredient'));
    });

    const deleteAfterChecks = (remove: () => Promise<unknown>) => {
      const target = service as unknown as {
        assertIngredientNotUsed: (...args: unknown[]) => Promise<void>;
      };
      const original = target.assertIngredientNotUsed.bind(service);
      vi.spyOn(target, 'assertIngredientNotUsed').mockImplementation(
        async (...args) => {
          await original(...args);
          await remove();
        },
      );
    };

    it('食譜被刪除時回找不到食譜', async () => {
      deleteAfterChecks(() =>
        db.delete(recipe).where(eq(recipe.id, 'gone-recipe')),
      );

      await expect(
        service.createIngredient('gone-recipe', {
          ingredientId: 'gone-ingredient',
          requiredQuantity: '1',
        }),
      ).rejects.toMatchObject({ response: { code: 'recipeNotFound' } });
    });

    it('食材被刪除時回找不到食材', async () => {
      deleteAfterChecks(() =>
        db.delete(ingredient).where(eq(ingredient.id, 'gone-ingredient')),
      );

      await expect(
        service.createIngredient('gone-recipe', {
          ingredientId: 'gone-ingredient',
          requiredQuantity: '1',
        }),
      ).rejects.toMatchObject({ response: { code: 'ingredientNotFound' } });
    });
  });
});
