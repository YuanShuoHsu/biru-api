import { PGlite } from '@electric-sql/pglite';
import { NotFoundException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  ingredientPriceHistory,
  recipe,
  supplier,
} from '../db/schema/inventory.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { SuppliersService } from './suppliers.service.js';

const ORG = 'org';

describe('SuppliersService.findOne', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: SuppliersService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new SuppliersService(
      db as unknown as DrizzleDB,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate ingredient, recipe, supplier, organization, "user" cascade',
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await client.exec(
      `insert into "user" (id, name, first_name, email, lang) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW')`,
    );
    await db
      .insert(supplier)
      .values({ id: 'supplier', name: '宇治', organizationId: ORG });
    await db.insert(ingredient).values(
      [
        { id: 'zebra', name: { en: 'Zebra', 'zh-TW': '一' } },
        { id: 'apple', name: { en: 'Apple', 'zh-TW': '二' } },
        { id: 'untranslated', name: { 'zh-TW': '三' } },
      ].map((row) => ({
        ...row,
        organizationId: ORG,
        supplierId: 'supplier',
        unitCode: 'GRM' as const,
      })),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('供應商同名時依 id 排出固定順序', async () => {
    await db.insert(supplier).values(
      ['c', 'a', 'b'].map((id) => ({
        id,
        name: '同名',
        organizationId: ORG,
      })),
    );

    const { data } = await service.findAll(ORG, {
      filterField: 'name',
      filterOperator: 'equals',
      filterValue: '同名',
    });

    expect(data.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  });

  it('依是否開立統一發票篩選與排序供應商', async () => {
    await db.insert(supplier).values([
      {
        id: 'invoiced',
        name: '開發票',
        organizationId: ORG,
        uniformInvoice: true,
      },
    ]);

    const { data: filtered } = await service.findAll(ORG, {
      filterField: 'uniformInvoice',
      filterOperator: 'is',
      filterValue: 'true',
    });
    expect(filtered.map(({ id }) => id)).toEqual(['invoiced']);

    const { data: notInvoiced } = await service.findAll(ORG, {
      filterField: 'uniformInvoice',
      filterOperator: 'is',
      filterValue: 'false',
    });
    expect(notInvoiced.map(({ id }) => id)).toEqual(['supplier']);

    const { data: sorted } = await service.findAll(ORG, {
      sortBy: 'uniformInvoice',
      sortDirection: 'desc',
    });
    expect(sorted.map(({ id }) => id)).toEqual(['invoiced', 'supplier']);
  });

  it('快速搜尋找得到供應該食材的供應商', async () => {
    await db
      .insert(supplier)
      .values({ id: 'other', name: '小山園', organizationId: ORG });

    const search = async (quickFilterValue: string) => {
      const { data, total } = await service.findAll(ORG, { quickFilterValue });
      return { ids: data.map(({ id }) => id), total };
    };

    expect(await search('Zebra')).toEqual({ ids: ['supplier'], total: 1 });
    expect(await search('三')).toEqual({ ids: ['supplier'], total: 1 });
    expect(await search('小山園')).toEqual({ ids: ['other'], total: 1 });
    expect(await search('沒有的食材')).toEqual({ ids: [], total: 0 });
  });

  it('依目前語系的名稱排序供應商的食材', async () => {
    const { ingredients, name } = await service.findOne('supplier');

    expect(name).toBe('宇治');
    expect(ingredients.map(({ id }) => id)).toEqual([
      'zebra',
      'untranslated',
      'apple',
    ]);
  });

  it('食材附上叫貨要看的包裝規格、報價與庫存', async () => {
    await db
      .update(ingredient)
      .set({
        eligibleQuantity: '1.5',
        eligibleQuantityUnitCode: 'KGM',
        inventoryLevel: '3000',
        price: '350',
      })
      .where(eq(ingredient.id, 'apple'));
    await db
      .update(ingredient)
      .set({ unlimitedStock: true })
      .where(eq(ingredient.id, 'zebra'));

    const { ingredients } = await service.findOne('supplier');

    expect(ingredients.find(({ id }) => id === 'apple')).toEqual({
      id: 'apple',
      inventoryLevel: '3000.000',
      inventoryLevelUnitText: null,
      name: { en: 'Apple', 'zh-TW': '二' },
      packageBaseQuantity: 1500,
      packageQuantity: '1.500',
      packageUnitCode: 'KGM',
      price: '350.00',
      priceCurrency: 'TWD',
      unitCode: 'GRM',
      unlimitedStock: false,
    });
    expect(ingredients.find(({ id }) => id === 'zebra')).toMatchObject({
      packageBaseQuantity: null,
      packageQuantity: null,
      unlimitedStock: true,
    });
  });

  it('目前語系沒有翻譯時以預設語系的名稱排序', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as I18nContext);

    const { ingredients } = await service.findOne('supplier');

    expect(ingredients.map(({ id }) => id)).toEqual([
      'apple',
      'zebra',
      'untranslated',
    ]);
  });

  it('不能把由來源食譜製成的食材綁到供應商', async () => {
    await db
      .insert(recipe)
      .values({ id: 'syrup', name: { 'zh-TW': '糖漿' }, organizationId: ORG });
    await db.insert(ingredient).values({
      id: 'sourced',
      name: { 'zh-TW': '自製糖漿' },
      organizationId: ORG,
      recipeId: 'syrup',
      unitCode: 'GRM',
    });

    await expect(
      service.update('supplier', { ingredientIds: ['apple', 'sourced'] }),
    ).rejects.toMatchObject({
      response: { code: 'purchaseFieldsOnSourcedIngredient' },
      status: 400,
    });
    await expect(
      service.create(ORG, { name: '新供應商', ingredientIds: ['sourced'] }),
    ).rejects.toMatchObject({
      response: { code: 'purchaseFieldsOnSourcedIngredient' },
      status: 400,
    });
    expect(
      await db
        .select({ id: ingredient.id, supplierId: ingredient.supplierId })
        .from(ingredient)
        .orderBy(ingredient.id),
    ).toEqual([
      { id: 'apple', supplierId: 'supplier' },
      { id: 'sourced', supplierId: null },
      { id: 'untranslated', supplierId: 'supplier' },
      { id: 'zebra', supplierId: 'supplier' },
    ]);
  });

  it('之前已綁定的來源食譜食材不擋，供應商仍可照原清單更新', async () => {
    await db
      .insert(recipe)
      .values({ id: 'syrup', name: { 'zh-TW': '糖漿' }, organizationId: ORG });
    await db
      .update(ingredient)
      .set({ recipeId: 'syrup' })
      .where(eq(ingredient.id, 'apple'));

    const updated = await service.update('supplier', {
      ingredientIds: ['apple', 'zebra'],
      name: '宇治抹茶',
    });

    expect(updated.name).toBe('宇治抹茶');
    expect(updated.ingredients.map(({ id }) => id).sort()).toEqual([
      'apple',
      'zebra',
    ]);
  });

  describe('改綁有報價的食材', () => {
    const historyOfMatcha = () =>
      db
        .select({
          supplierId: ingredientPriceHistory.supplierId,
          createdBy: ingredientPriceHistory.createdBy,
        })
        .from(ingredientPriceHistory)
        .where(eq(ingredientPriceHistory.ingredientId, 'matcha'))
        .orderBy(ingredientPriceHistory.createdAt, ingredientPriceHistory.id);

    beforeEach(async () => {
      await db.insert(ingredient).values({
        id: 'matcha',
        name: { 'zh-TW': '抹茶粉' },
        organizationId: ORG,
        supplierId: 'supplier',
        unitCode: 'GRM',
        price: '500',
        eligibleQuantity: '1000',
        eligibleQuantityUnitCode: 'GRM',
      });
      await db.insert(ingredientPriceHistory).values({
        id: 'initial',
        ingredientId: 'matcha',
        price: '500',
        eligibleQuantity: '1000',
        eligibleQuantityUnitCode: 'GRM',
        supplierId: 'supplier',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
    });

    it('從其他供應商改綁時記一筆新供應商的報價', async () => {
      const created = await service.create(
        ORG,
        { name: '八女', ingredientIds: ['matcha'] },
        'amy',
      );

      expect(await historyOfMatcha()).toEqual([
        { supplierId: 'supplier', createdBy: null },
        { supplierId: created.id, createdBy: 'amy' },
      ]);
    });

    it('解除綁定時記一筆沒有供應商的報價', async () => {
      await service.update('supplier', { ingredientIds: ['zebra'] }, 'amy');

      expect(await historyOfMatcha()).toEqual([
        { supplierId: 'supplier', createdBy: null },
        { supplierId: null, createdBy: 'amy' },
      ]);
    });

    it('綁定清單沒變時不記', async () => {
      await service.update(
        'supplier',
        { ingredientIds: ['matcha', 'zebra', 'apple', 'untranslated'] },
        'amy',
      );

      expect(await historyOfMatcha()).toHaveLength(1);
    });
  });

  describe('刪除後還原', () => {
    const actor = { id: 'amy', name: 'Amy', email: 'amy@example.com' };

    const restore = async (...recordIds: string[]) => {
      const { rows } = await client.query<{ batch_id: number }>(
        `select batch_id from deleted_record where table_name = 'supplier' and record_id = any($1)`,
        [recordIds],
      );
      await new DeletedRecordsService(
        db as unknown as DrizzleDB,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { emit: vi.fn() } as unknown as EventEmitter2,
        {} as never,
        {} as never,
        new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      ).restore(
        rows.map(({ batch_id }) => batch_id),
        actor,
      );
    };

    const supplierIds = async () =>
      Object.fromEntries(
        (
          await db
            .select({ id: ingredient.id, supplierId: ingredient.supplierId })
            .from(ingredient)
        ).map(({ id, supplierId }) => [id, supplierId]),
      );

    const histories = () =>
      db
        .select({
          price: ingredientPriceHistory.price,
          supplierId: ingredientPriceHistory.supplierId,
          createdBy: ingredientPriceHistory.createdBy,
        })
        .from(ingredientPriceHistory)
        .orderBy(asc(ingredientPriceHistory.createdAt));

    beforeEach(async () => {
      await client.exec('truncate deleted_record, audit_log');
      await db
        .update(ingredient)
        .set({
          price: '500',
          eligibleQuantity: '1000',
          eligibleQuantityUnitCode: 'GRM',
        })
        .where(eq(ingredient.id, 'apple'));
      await db.insert(ingredientPriceHistory).values({
        id: 'initial',
        ingredientId: 'apple',
        price: '500',
        eligibleQuantity: '1000',
        eligibleQuantityUnitCode: 'GRM',
        supplierId: 'supplier',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
    });

    it('接回食材、報價、進貨單與採購單，報價沒變時不重複記', async () => {
      await client.exec(`
        insert into inventory_receipt (id, organization_id, received_at, supplier_id) values ('receipt', '${ORG}', now(), 'supplier');
        insert into purchase_order (id, organization_id, supplier_id) values ('order', '${ORG}', 'supplier');
      `);

      await service.remove('supplier');
      expect(await supplierIds()).toEqual({
        apple: null,
        untranslated: null,
        zebra: null,
      });
      await restore('supplier');

      expect(await supplierIds()).toEqual({
        apple: 'supplier',
        untranslated: 'supplier',
        zebra: 'supplier',
      });
      expect(await histories()).toEqual([
        { price: '500.00', supplierId: 'supplier', createdBy: null },
      ]);
      const { rows } = await client.query(
        'select supplier_id from inventory_receipt union all select supplier_id from purchase_order',
      );
      expect(rows).toEqual([
        { supplier_id: 'supplier' },
        { supplier_id: 'supplier' },
      ]);
      const audits = await db.select().from(schema.auditLog);
      expect(audits).toHaveLength(1);
      expect(JSON.stringify(audits[0].changes)).not.toMatch(
        /references|apple/i,
      );
    });

    it('刪除期間改過報價的食材，接回時記一筆供應商的報價', async () => {
      await service.remove('supplier');
      const [changed] = await db
        .update(ingredient)
        .set({ price: '600' })
        .where(eq(ingredient.id, 'apple'))
        .returning();
      await new IngredientPriceHistoryService(
        db as unknown as DrizzleDB,
      ).record(db as unknown as DrizzleDB, changed);
      await restore('supplier');

      expect(await histories()).toEqual([
        { price: '500.00', supplierId: 'supplier', createdBy: null },
        { price: '600.00', supplierId: null, createdBy: null },
        { price: '600.00', supplierId: 'supplier', createdBy: 'amy' },
      ]);
    });

    it('不蓋掉後來改選的供應商，也不接回已改由食譜製成或屬於其他門市的食材', async () => {
      await db
        .insert(supplier)
        .values({ id: 'chosen', name: '八女', organizationId: ORG });
      await client.exec(`
        insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
        insert into recipe (id, name, organization_id) values ('syrup', '{"zh-TW":"糖漿"}', '${ORG}');
      `);

      await service.remove('supplier');
      await client.exec(`
        update ingredient set supplier_id = 'chosen' where id = 'apple';
        update ingredient set recipe_id = 'syrup' where id = 'zebra';
        update ingredient set organization_id = 'other' where id = 'untranslated';
      `);
      await restore('supplier');

      expect(await supplierIds()).toEqual({
        apple: 'chosen',
        untranslated: null,
        zebra: null,
      });
    });

    it('批次刪除的每筆各自接回自己的食材', async () => {
      await db
        .insert(supplier)
        .values({ id: 'second', name: '八女', organizationId: ORG });
      await db
        .update(ingredient)
        .set({ supplierId: 'second' })
        .where(eq(ingredient.id, 'zebra'));

      await service.removeMany(ORG, ['supplier', 'second']);
      await restore('second');
      expect(await supplierIds()).toEqual({
        apple: null,
        untranslated: null,
        zebra: 'second',
      });

      await restore('supplier');
      expect(await supplierIds()).toEqual({
        apple: 'supplier',
        untranslated: 'supplier',
        zebra: 'second',
      });
    });

    it('沒有記下引用的舊紀錄照舊還原', async () => {
      await db.delete(supplier).where(eq(supplier.id, 'supplier'));
      await restore('supplier');

      expect((await service.findOne('supplier')).ingredients).toEqual([]);
    });

    it('整間門市刪除再還原時，食材與報價保有原本的供應商', async () => {
      await client.query('delete from organization where id = $1', [ORG]);
      const { rows } = await client.query(
        `select table_name, data ->> 'supplier_id' as supplier_id, data ? 'restore_references' as has_references from deleted_record where table_name in ('supplier', 'ingredient', 'ingredient_price_history') order by table_name, record_id`,
      );

      expect(rows).toEqual([
        ...['ingredient', 'ingredient', 'ingredient'].map((table_name) => ({
          table_name,
          supplier_id: 'supplier',
          has_references: false,
        })),
        {
          table_name: 'ingredient_price_history',
          supplier_id: 'supplier',
          has_references: false,
        },
        { table_name: 'supplier', supplier_id: null, has_references: false },
      ]);
    });
  });

  it('找不到供應商時回 404', async () => {
    await expect(service.findOne('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('找不到供應商時帶代碼與目前語系的訊息', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string) => `translated:${key}`,
    } as unknown as I18nContext);

    await expect(service.findOne('missing')).rejects.toMatchObject({
      response: {
        code: 'supplierNotFound',
        message: 'translated:common.inventory.supplierNotFound',
      },
    });
  });
});
