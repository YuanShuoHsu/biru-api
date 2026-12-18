import { readFileSync } from 'node:fs';

import { PGlite } from '@electric-sql/pglite';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  ingredientPriceHistory,
  recipe,
  supplier,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { IngredientsService } from './ingredients.service.js';
import type { InventoryTransactionsService } from './inventory-transactions.service.js';

const ORG = 'org';

describe('食材報價歷史', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let history: IngredientPriceHistoryService;
  let ingredients: IngredientsService;

  const historyOf = (ingredientId: string) =>
    db
      .select()
      .from(ingredientPriceHistory)
      .where(eq(ingredientPriceHistory.ingredientId, ingredientId))
      .orderBy(asc(ingredientPriceHistory.createdAt));

  const createMatcha = () =>
    ingredients.create(
      ORG,
      {
        name: { 'zh-TW': '抹茶粉' },
        unitCode: 'GRM',
        price: '500',
        eligibleQuantity: '1000',
        eligibleQuantityUnitCode: 'GRM',
        supplierId: 'uji',
      },
      'amy',
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    history = new IngredientPriceHistoryService(db);
    ingredients = new IngredientsService(
      db,
      { notifyLowStock: () => {} } as unknown as InventoryTransactionsService,
      history,
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate ingredient, recipe, supplier, organization, "user" cascade',
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${ORG}', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'), ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW');`,
    );
    await db
      .insert(supplier)
      .values({ id: 'uji', name: '宇治', organizationId: ORG });
  });

  it('建立帶報價的食材時記一筆', async () => {
    const created = await createMatcha();

    expect(await historyOf(created.id)).toMatchObject([
      {
        price: '500.00',
        eligibleQuantity: '1000.000',
        eligibleQuantityUnitCode: 'GRM',
        supplierId: 'uji',
        createdBy: 'amy',
      },
    ]);
  });

  it('沒有報價的食材不記', async () => {
    const created = await ingredients.create(
      ORG,
      { name: { 'zh-TW': '水' }, unitCode: 'MLT' },
      'amy',
    );

    expect(await historyOf(created.id)).toEqual([]);
  });

  it('自製食材不記', async () => {
    await db.insert(recipe).values({
      id: 'syrup',
      name: { 'zh-TW': '糖漿' },
      organizationId: ORG,
      recipeYieldQuantity: '1000',
      recipeYieldUnitCode: 'MLT',
    });

    const created = await ingredients.create(
      ORG,
      { name: { 'zh-TW': '糖漿' }, unitCode: 'MLT', recipeId: 'syrup' },
      'amy',
    );

    expect(await historyOf(created.id)).toEqual([]);
  });

  it('改價時記一筆並帶操作者', async () => {
    const { id } = await createMatcha();

    await ingredients.update(id, { price: '600' }, 'ben');

    expect(await historyOf(id)).toMatchObject([
      { price: '500.00', createdBy: 'amy' },
      { price: '600.00', createdBy: 'ben' },
    ]);
  });

  it('只改名稱不記', async () => {
    const { id } = await createMatcha();

    await ingredients.update(id, { name: { 'zh-TW': '宇治抹茶粉' } }, 'ben');

    expect(await historyOf(id)).toHaveLength(1);
  });

  it('包裝加倍且價格加倍時每基準單位價格不變，不記', async () => {
    const { id } = await createMatcha();

    await ingredients.update(
      id,
      { price: '1000', eligibleQuantity: '2000' },
      'ben',
    );

    expect(await historyOf(id)).toHaveLength(1);
  });

  it('換成等值的包裝單位不記', async () => {
    const { id } = await createMatcha();

    await ingredients.update(
      id,
      { eligibleQuantity: '1', eligibleQuantityUnitCode: 'KGM' },
      'ben',
    );

    expect(await historyOf(id)).toHaveLength(1);
  });

  it('換算後只差浮點誤差時不記', async () => {
    const { id } = await createMatcha();
    await ingredients.update(
      id,
      { price: '7', eligibleQuantity: '1001' },
      'ben',
    );

    await ingredients.update(
      id,
      { eligibleQuantity: '1.001', eligibleQuantityUnitCode: 'KGM' },
      'ben',
    );

    expect(await historyOf(id)).toHaveLength(2);
  });

  it('換供應商時即使單價不變也記一筆', async () => {
    const { id } = await createMatcha();
    await db
      .insert(supplier)
      .values({ id: 'yame', name: '八女', organizationId: ORG });

    await ingredients.update(id, { supplierId: 'yame' }, 'ben');

    expect(await historyOf(id)).toMatchObject([
      { supplierId: 'uji' },
      { supplierId: 'yame', createdBy: 'ben' },
    ]);
  });

  it('migration 回填既有報價，時間與操作者取自最近一次改報價的異動紀錄', async () => {
    const statements = readFileSync(
      'drizzle/0317_ingredient_price_history.sql',
      'utf8',
    ).split('--> statement-breakpoint');
    const backfill = statements.find((statement) =>
      statement.includes('INSERT INTO'),
    )!;
    await db.insert(recipe).values({
      id: 'syrup',
      name: { 'zh-TW': '糖漿' },
      organizationId: ORG,
      recipeYieldQuantity: '1000',
      recipeYieldUnitCode: 'MLT',
    });
    await db.insert(ingredient).values([
      {
        id: 'quoted',
        name: { 'zh-TW': '抹茶粉' },
        organizationId: ORG,
        unitCode: 'GRM',
        price: '500',
        eligibleQuantity: '1000',
        eligibleQuantityUnitCode: 'GRM',
        supplierId: 'uji',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        id: 'never-audited',
        name: { 'zh-TW': '糖' },
        organizationId: ORG,
        unitCode: 'GRM',
        price: '50',
        eligibleQuantity: '1000',
        eligibleQuantityUnitCode: 'GRM',
        createdAt: new Date('2026-02-01T00:00:00Z'),
      },
      {
        id: 'unpriced',
        name: { 'zh-TW': '水' },
        organizationId: ORG,
        unitCode: 'MLT',
      },
      {
        id: 'sourced',
        name: { 'zh-TW': '糖漿' },
        organizationId: ORG,
        unitCode: 'MLT',
        recipeId: 'syrup',
      },
    ]);
    await client.exec(
      `insert into audit_log (id, actor_id, actor_name, actor_email, organization_id, resource, resource_id, action, changes, created_at) values
        ('a1', 'amy', 'Amy', 'amy@example.com', '${ORG}', 'ingredient', 'quoted', 'update', '{"price":{"before":"400.00","after":"500.00"}}', '2026-03-01T00:00:00Z'),
        ('a2', 'ben', 'Ben', 'ben@example.com', '${ORG}', 'ingredient', 'quoted', 'update', '{"supplierId":{"before":null,"after":"uji"}}', '2026-03-15T00:00:00Z'),
        ('a3', 'amy', 'Amy', 'amy@example.com', '${ORG}', 'ingredient', 'quoted', 'update', '{"name":{"before":"x","after":"y"}}', '2026-04-01T00:00:00Z');
       delete from ingredient_price_history;`,
    );

    await client.exec(backfill);

    const rows = await db
      .select()
      .from(ingredientPriceHistory)
      .orderBy(ingredientPriceHistory.ingredientId);
    expect(rows).toMatchObject([
      {
        ingredientId: 'never-audited',
        createdBy: null,
        createdAt: new Date('2026-02-01T00:00:00Z'),
      },
      {
        ingredientId: 'quoted',
        price: '500.00',
        supplierId: 'uji',
        createdBy: 'ben',
        createdAt: new Date('2026-03-15T00:00:00Z'),
      },
    ]);
  });

  it('依時間新到舊列出報價歷史並帶操作者與供應商', async () => {
    const { id } = await createMatcha();
    await db
      .update(ingredientPriceHistory)
      .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
      .where(eq(ingredientPriceHistory.ingredientId, id));
    await db.insert(ingredientPriceHistory).values({
      id: 'later',
      ingredientId: id,
      price: '1200',
      eligibleQuantity: '2',
      eligibleQuantityUnitCode: 'KGM',
      supplierId: null,
      createdBy: 'ben',
      createdAt: new Date('2026-02-01T00:00:00Z'),
    });

    const { data, total } = await history.findAll(id);

    expect(total).toBe(2);
    expect(data).toMatchObject([
      {
        id: 'later',
        price: '1200.00',
        priceCurrency: 'TWD',
        packageQuantity: '2.000',
        packageUnitCode: 'KGM',
        packageBaseQuantity: 2000,
        unitPrice: 0.6,
        supplierId: null,
        supplierName: null,
        createdBy: 'ben',
        createdByName: 'Ben',
        createdByEmail: 'ben@example.com',
      },
      {
        price: '500.00',
        packageBaseQuantity: 1000,
        unitPrice: 0.5,
        supplierId: 'uji',
        supplierName: '宇治',
        createdBy: 'amy',
        createdByName: 'Amy',
        createdByEmail: 'amy@example.com',
      },
    ]);
  });

  it('食材不存在時回 404', async () => {
    await expect(history.findAll('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
