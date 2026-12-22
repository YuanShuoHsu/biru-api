import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { auditLog } from '../db/schema/audit.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  ingredientPriceHistory,
  inventoryLot,
  inventoryTransaction,
  recipe,
  supplier,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { IngredientImportService } from './ingredient-import.service.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';

const ORG = 'org';
const ACTOR = { id: 'amy', name: 'Amy', email: 'amy@example.com' };

const HEADER =
  'name.zh-TW,name.en,name.ja,name.ko,name.zh-CN,unitCode,price,eligibleQuantity,eligibleQuantityUnitCode';
const NAMES = (zhTW: string) => `${zhTW},${zhTW},${zhTW},${zhTW},${zhTW}`;

const csv = (...lines: string[]) => Buffer.from(lines.join('\r\n'));

const NAME = { en: '牛奶', ja: '牛奶', ko: '牛奶', 'zh-CN': '牛奶' };

describe('IngredientImportService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: IngredientImportService;

  const run = (
    file: Buffer,
    options: Partial<Parameters<IngredientImportService['import']>[2]> = {},
  ) =>
    service.import(ORG, file, {
      canCreate: true,
      canUpdate: true,
      actor: ACTOR,
      ...options,
    });

  const ingredients = () =>
    db
      .select()
      .from(ingredient)
      .where(eq(ingredient.organizationId, ORG))
      .orderBy(ingredient.sortOrder);

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    const priceHistory = new IngredientPriceHistoryService(db);
    service = new IngredientImportService(
      db,
      priceHistory,
      new InventoryTransactionsService(db, new EventEmitter2(), priceHistory),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate audit_log, ingredient, supplier, recipe, organization, "user" cascade',
    );
    await client.query(
      `insert into "user" (id, name, first_name, email, lang) values ($1, $2, $2, $3, 'zh-TW')`,
      [ACTOR.id, ACTOR.name, ACTOR.email],
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(supplier).values([
      { id: 'cross', name: '全國食材廣場', organizationId: ORG },
      { id: 'uji', name: '宇治', organizationId: ORG },
    ]);
    await db.insert(ingredient).values({
      id: 'milk',
      organizationId: ORG,
      name: { 'zh-TW': '牛奶', ...NAME },
      brand: '光泉',
      unitCode: 'GRM',
      price: '90.00',
      eligibleQuantity: '936.000',
      eligibleQuantityUnitCode: 'GRM',
      inventoryLevel: '1000.000',
      lowStockThreshold: '500.000',
    });
  });

  it('範本可以原樣匯入', async () => {
    await expect(
      run(Buffer.from(service.template()), { dryRun: true }),
    ).resolves.toEqual({
      rows: [{ row: 2, action: 'create', errors: [], name: '抹茶粉' }],
    });
  });

  it('dryRun 只回傳每列結果，不寫入', async () => {
    const result = await run(
      csv(
        HEADER + ',inventoryLevel',
        `${NAMES('牛奶')},GRM,95,936,GRM,`,
        `${NAMES('抹茶粉')},GRM,950,100,GRM,500`,
      ),
      { dryRun: true },
    );

    expect(result.rows).toEqual([
      { row: 2, action: 'update', errors: [], name: '牛奶' },
      { row: 3, action: 'create', errors: [], name: '抹茶粉' },
    ]);
    expect(await ingredients()).toMatchObject([
      { id: 'milk', price: '90.00', inventoryLevel: '1000.000' },
    ]);
    expect(await db.select().from(inventoryTransaction)).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('新增的食材對應供應商並以期初庫存寫入盤點帳本', async () => {
    const { rows } = await run(
      csv(
        `${HEADER},supplier,shelfLifeDays,unlimitedStock,inventoryLevel`,
        ` 抹茶粉 ,Matcha,抹茶,말차,抹茶粉,GRM,950,100,GRM, 全國食材廣場 ,365,FALSE,500`,
      ),
    );

    expect(rows).toEqual([
      { row: 2, action: 'create', errors: [], name: '抹茶粉' },
    ]);
    const [created, milk] = await ingredients();
    expect(created).toMatchObject({
      name: { 'zh-TW': '抹茶粉', en: 'Matcha' },
      supplierId: 'cross',
      shelfLifeDays: 365,
      unlimitedStock: false,
      inventoryLevel: '500.000',
      sortOrder: 0,
    });
    expect(milk).toMatchObject({ id: 'milk', sortOrder: 1 });
    expect(
      await db
        .select({
          quantity: inventoryTransaction.quantity,
          openingStock: inventoryTransaction.openingStock,
          createdBy: inventoryTransaction.createdBy,
        })
        .from(inventoryTransaction),
    ).toEqual([{ quantity: '500.000', openingStock: true, createdBy: 'amy' }]);
    expect(
      await db
        .select({ remaining: inventoryLot.remaining })
        .from(inventoryLot)
        .where(eq(inventoryLot.ingredientId, created.id)),
    ).toEqual([{ remaining: '500.000' }]);
    expect(
      await db
        .select({ ingredientId: ingredientPriceHistory.ingredientId })
        .from(ingredientPriceHistory),
    ).toEqual([{ ingredientId: created.id }]);
    expect(
      await db
        .select({
          action: auditLog.action,
          resource: auditLog.resource,
          resourceId: auditLog.resourceId,
          actorEmail: auditLog.actorEmail,
          inventoryLevel: auditLog.changes,
        })
        .from(auditLog),
    ).toEqual([
      {
        action: 'create',
        resource: 'ingredient',
        resourceId: created.id,
        actorEmail: ACTOR.email,
        inventoryLevel: expect.objectContaining({
          inventoryLevel: { before: null, after: '500.000' },
          supplierId: { before: null, after: 'cross' },
        }),
      },
    ]);
  });

  it('標示欄位可用換行或頓號列多個值，更新時留白的欄位不改', async () => {
    const header = `${HEADER},porkOrigins,beefOrigins,allergens,geneticallyModified,containsMeat,containsEgg,containsMilk,containsFivePungent,labelsConfirmed`;
    await run(
      csv(
        header,
        `${NAMES('培根')},GRM,300,1000,GRM,"US\nCA",,Soybean、Gluten,FALSE,TRUE,,,,true`,
        `${NAMES('牛奶')},GRM,95,936,GRM,,,Milk,,,,true,,`,
      ),
    );

    const labelsOf = async (name: string) =>
      (await ingredients()).find((row) => row.name['zh-TW'] === name);
    expect(await labelsOf('培根')).toMatchObject({
      animalOrigins: { pork: ['US', 'CA'] },
      allergens: ['Soybean', 'Gluten'],
      geneticallyModified: false,
      containsMeat: true,
      containsMilk: false,
      labelsConfirmed: true,
    });
    expect(await labelsOf('牛奶')).toMatchObject({
      animalOrigins: null,
      allergens: ['Milk'],
      containsMilk: true,
      labelsConfirmed: false,
    });

    await run(csv(header, `${NAMES('培根')},GRM,300,1000,GRM,,AU,,true,,,,,`));

    expect(await labelsOf('培根')).toMatchObject({
      animalOrigins: { pork: ['US', 'CA'], beef: ['AU'] },
      allergens: ['Soybean', 'Gluten'],
      geneticallyModified: true,
      containsMeat: true,
      labelsConfirmed: true,
    });
  });

  it('標示欄位的值不合法時回報該欄', async () => {
    const { rows } = await run(
      csv(
        `${HEADER},porkOrigins,allergens,containsMilk`,
        `${NAMES('培根')},GRM,300,1000,GRM,台灣,Nuts,是`,
      ),
      { dryRun: true },
    );

    expect(rows[0].action).toBe('error');
    expect(new Set(rows[0].errors.map(({ column }) => column))).toEqual(
      new Set(['allergens', 'containsMilk', 'porkOrigins']),
    );
  });

  it('同名的食材就更新、留白的欄位不改', async () => {
    const { rows } = await run(
      csv(
        `${HEADER},brand,supplier,inventoryLevel`,
        `${NAMES('牛奶')},GRM,95,936,GRM,,宇治,`,
      ),
    );

    expect(rows).toEqual([
      { row: 2, action: 'update', errors: [], name: '牛奶' },
    ]);
    expect(await ingredients()).toMatchObject([
      {
        id: 'milk',
        brand: '光泉',
        price: '95.00',
        supplierId: 'uji',
        inventoryLevel: '1000.000',
        sortOrder: 0,
      },
    ]);
    expect(await db.select().from(inventoryTransaction)).toEqual([]);
    expect(
      await db
        .select({ action: auditLog.action, changes: auditLog.changes })
        .from(auditLog),
    ).toEqual([
      {
        action: 'update',
        changes: {
          price: { before: '90.00', after: '95.00' },
          supplierId: { before: null, after: 'uji' },
        },
      },
    ]);
  });

  it('既有食材的名稱前後有空白也比對得到', async () => {
    await db
      .update(ingredient)
      .set({ name: { 'zh-TW': ' 牛奶 ', ...NAME } })
      .where(eq(ingredient.id, 'milk'));

    await expect(
      run(csv(HEADER, `${NAMES('牛奶')},GRM,90,936,GRM`), { dryRun: true }),
    ).resolves.toEqual({
      rows: [{ row: 2, action: 'update', errors: [], name: '牛奶' }],
    });
  });

  it('既有食材的列帶庫存時拒絕，期初庫存只用在新增', async () => {
    const file = csv(
      `${HEADER},inventoryLevel`,
      `${NAMES('牛奶')},GRM,95,936,GRM,400`,
    );

    expect((await run(file, { dryRun: true })).rows).toEqual([
      {
        row: 2,
        name: '牛奶',
        action: 'error',
        errors: [
          {
            column: 'inventoryLevel',
            code: 'importInventoryLevelOnUpdate',
            message: 'importInventoryLevelOnUpdate',
          },
        ],
      },
    ]);
    await expect(run(file)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'importRowsInvalid' }),
    });
    expect(await ingredients()).toMatchObject([
      { id: 'milk', price: '90.00', inventoryLevel: '1000.000' },
    ]);
    expect(await db.select().from(inventoryTransaction)).toEqual([]);
  });

  it('既有食材的計量單位與檔案不同時拒絕，庫存與食譜用量不會換算', async () => {
    await db
      .update(ingredient)
      .set({ unitCode: 'MLT' })
      .where(eq(ingredient.id, 'milk'));
    const file = csv(HEADER, `${NAMES('牛奶')},GRM,95,936,GRM`);

    expect((await run(file, { dryRun: true })).rows).toEqual([
      {
        row: 2,
        name: '牛奶',
        action: 'error',
        errors: [
          {
            column: 'unitCode',
            code: 'importUnitCodeOnUpdate',
            message: 'importUnitCodeOnUpdate',
          },
        ],
      },
    ]);
    await expect(run(file)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'importRowsInvalid' }),
    });
    expect(await ingredients()).toMatchObject([
      { id: 'milk', unitCode: 'MLT', price: '90.00' },
    ]);
  });

  it('新增的食材依 CSV 順序排在最前面，沒有變更的更新列不記異動', async () => {
    const { rows } = await run(
      csv(
        `${HEADER},brand`,
        `${NAMES('甲')},GRM,1,1,GRM,`,
        `${NAMES('乙')},GRM,1,1,GRM,`,
        `${NAMES('牛奶')},GRM,90,936,GRM,光泉`,
      ),
    );

    expect(rows.map(({ action }) => action)).toEqual([
      'create',
      'create',
      'update',
    ]);
    expect(
      (await ingredients()).map(({ name, sortOrder }) => [
        name['zh-TW'],
        sortOrder,
      ]),
    ).toEqual([
      ['甲', 0],
      ['乙', 1],
      ['牛奶', 2],
    ]);
    expect(
      await db
        .select({ action: auditLog.action })
        .from(auditLog)
        .orderBy(auditLog.action),
    ).toEqual([{ action: 'create' }, { action: 'create' }]);
  });

  it('逐列回報錯誤，任一列有錯就整個檔案都不寫入', async () => {
    await db.insert(recipe).values({
      id: 'syrup-recipe',
      organizationId: ORG,
      name: { 'zh-TW': '糖漿' },
    });
    await db.insert(ingredient).values({
      id: 'syrup',
      organizationId: ORG,
      name: { 'zh-TW': '糖漿' },
      unitCode: 'GRM',
      recipeId: 'syrup-recipe',
    });

    const file = csv(
      `${HEADER},supplier`,
      `${NAMES('抹茶粉')},GRM,950,100,GRM,`,
      `${NAMES('可可粉')},GRM,950,100,MLT,不存在`,
      `${NAMES('糖漿')},GRM,1,1,GRM,`,
      `可可,,,,,GRM,950,100,GRM,`,
    );

    expect((await run(file, { dryRun: true })).rows).toEqual([
      { row: 2, action: 'create', errors: [], name: '抹茶粉' },
      {
        row: 3,
        name: '可可粉',
        action: 'error',
        errors: [
          {
            column: 'supplier',
            code: 'importSupplierNotFound',
            message: 'importSupplierNotFound',
          },
          {
            column: 'eligibleQuantityUnitCode',
            code: 'importValueInvalid',
            message: 'importValueInvalid',
          },
        ],
      },
      {
        row: 4,
        name: '糖漿',
        action: 'error',
        errors: [
          {
            column: 'name.zh-TW',
            code: 'importIngredientSourced',
            message: 'importIngredientSourced',
          },
        ],
      },
      {
        row: 5,
        name: '可可',
        action: 'error',
        errors: [
          {
            column: 'name',
            code: 'importValueInvalid',
            message: 'importValueInvalid',
          },
        ],
      },
    ]);
    await expect(run(file)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'importRowsInvalid' }),
    });
    expect(await ingredients()).toHaveLength(2);
  });

  it.each(['image', 'recipeId', 'transactionNote', 'allergens'])(
    '範本以外的欄位 %s 都算錯誤',
    async (column) => {
      const { rows } = await run(
        csv(`${HEADER},${column}`, `${NAMES('甲')},GRM,1,1,GRM,x`),
        { dryRun: true },
      );

      expect(rows).toEqual([
        {
          row: 2,
          name: '甲',
          action: 'error',
          errors: [
            {
              column,
              code: 'importValueInvalid',
              message: 'importValueInvalid',
            },
          ],
        },
      ]);
    },
  );

  it('檔案內同名、既有資料或供應商有多筆同名時不知道要對應哪一筆', async () => {
    await db.insert(ingredient).values({
      id: 'milk-2',
      organizationId: ORG,
      name: { 'zh-TW': '牛奶' },
      unitCode: 'GRM',
    });
    await db
      .insert(supplier)
      .values({ id: 'uji-2', name: ' 宇治 ', organizationId: ORG });

    const { rows } = await run(
      csv(
        `${HEADER},supplier`,
        `${NAMES('甲')},GRM,1,1,GRM,`,
        `${NAMES('甲')},GRM,1,1,GRM,`,
        `${NAMES('牛奶')},GRM,1,1,GRM,`,
        `${NAMES('乙')},GRM,1,1,GRM,宇治`,
      ),
      { dryRun: true },
    );

    expect(
      rows.map(({ errors }) =>
        errors.map(({ code, column }) => `${column}:${code}`),
      ),
    ).toEqual([
      [],
      ['name.zh-TW:importNameDuplicated'],
      ['name.zh-TW:importNameAmbiguous'],
      ['supplier:importNameAmbiguous'],
    ]);
  });

  it('寫入途中失敗時整批回滾', async () => {
    await expect(
      run(
        csv(
          `${HEADER},note,inventoryLevel`,
          `${NAMES('甲')},GRM,1,1,GRM,ok,10`,
          `${NAMES('牛奶')},GRM,1,1,GRM,ok,`,
          `${NAMES('乙')},GRM,1,1,GRM,"\u0000",`,
        ),
      ),
    ).rejects.toThrow();

    expect(await ingredients()).toMatchObject([
      { id: 'milk', price: '90.00', inventoryLevel: '1000.000', sortOrder: 0 },
    ]);
    expect(await db.select().from(inventoryTransaction)).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('缺少新增或更新權限時拒絕需要它的檔案', async () => {
    await expect(
      run(csv(HEADER, `${NAMES('甲')},GRM,1,1,GRM`), {
        dryRun: true,
        canCreate: false,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      run(csv(HEADER, `${NAMES('牛奶')},GRM,1,1,GRM`), {
        dryRun: true,
        canUpdate: false,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      run(csv(HEADER, `${NAMES('牛奶')},GRM,1,1,GRM`), {
        dryRun: true,
        canCreate: false,
      }),
    ).resolves.toMatchObject({ rows: [{ action: 'update' }] });
  });
});
