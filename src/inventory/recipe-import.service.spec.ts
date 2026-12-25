import { PGlite } from '@electric-sql/pglite';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { auditLog } from '../db/schema/audit.js';
import { deletedRecord } from '../db/schema/deleted-records.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import { modifier } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { RecipeImportService } from './recipe-import.service.js';

const ORG = 'org';
const ACTOR = { id: 'amy', name: 'Amy', email: 'amy@example.com' };

const csv = (...rows: string[][]) =>
  Buffer.from(
    rows
      .map((row) =>
        row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(','),
      )
      .join('\r\n'),
  );

describe('RecipeImportService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: RecipeImportService;

  const run = (
    file: Buffer,
    options: Partial<Parameters<RecipeImportService['import']>[2]> = {},
  ) =>
    service.import(ORG, file, {
      canCreate: true,
      canUpdate: true,
      canDelete: true,
      actor: ACTOR,
      ...options,
    });

  const errorsOf = async (file: Buffer) =>
    (await run(file, { dryRun: true })).rows.map(({ errors }) =>
      errors.map(({ code, column }) => `${column}:${code}`),
    );

  const recipeNamed = async (name: string) =>
    (await db.select().from(recipe)).find((row) => row.name['zh-TW'] === name)!;

  const materialsOf = (recipeId: string) =>
    db
      .select({
        id: recipeIngredient.id,
        ingredientId: recipeIngredient.ingredientId,
        requiredQuantity: recipeIngredient.requiredQuantity,
        sortOrder: recipeIngredient.sortOrder,
      })
      .from(recipeIngredient)
      .where(eq(recipeIngredient.recipeId, recipeId))
      .orderBy(asc(recipeIngredient.sortOrder));

  const audits = () =>
    db
      .select({
        action: auditLog.action,
        resource: auditLog.resource,
        resourceId: auditLog.resourceId,
        resourceLabel: auditLog.resourceLabel,
        changes: auditLog.changes,
      })
      .from(auditLog);

  const seedModifiers = () =>
    client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values
        ('menu', '${ORG}', '{"zh-TW":"菜單"}'),
        ('other-menu', 'other', '{"zh-TW":"菜單"}');
      insert into catalog_modifier_group (id, owner_organization_id, display_name) values
        ('brand', null, '{"zh-TW":" 加料 "}'),
        ('local', '${ORG}', '{"zh-TW":"本店"}'),
        ('foreign', 'other', '{"zh-TW":"別店"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values
        ('shot', 'brand', '{"zh-TW":"濃縮 "}'),
        ('pearl', 'brand', '{"zh-TW":"珍珠"}'),
        ('jelly-1', 'brand', '{"zh-TW":"仙草"}'),
        ('jelly-2', 'brand', '{"zh-TW":"仙草"}'),
        ('foam', 'local', '{"zh-TW":"奶蓋"}'),
        ('taro', 'foreign', '{"zh-TW":"芋圓"}');
    `);

  const storeModifiers = () =>
    db
      .select({
        id: modifier.id,
        menuId: modifier.menuId,
        catalogModifierId: modifier.catalogModifierId,
      })
      .from(modifier);

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new RecipeImportService(db);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate audit_log, deleted_record, ingredient, recipe, menu, catalog_section, catalog_item, organization, "user" cascade',
    );
    await client.query(
      `insert into "user" (id, name, first_name, email, lang) values ($1, $2, $2, $3, 'zh-TW')`,
      [ACTOR.id, ACTOR.name, ACTOR.email],
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values(
      [
        { id: 'milk', name: { 'zh-TW': '全脂牛奶' } },
        { id: 'matcha', name: { 'zh-TW': ' 抹茶粉 ' } },
        { id: 'sugar', name: { 'zh-TW': '糖' } },
      ].map((row) => ({
        ...row,
        organizationId: ORG,
        unitCode: 'GRM' as const,
      })),
    );
    await db.insert(recipe).values({
      id: 'latte',
      organizationId: ORG,
      name: { 'zh-TW': '抹茶拿鐵', en: 'Matcha Latte' },
      recipeInstructions: [
        { 'zh-TW': '刷抹茶', en: 'Whisk' },
        { 'zh-TW': '倒牛奶', en: 'Pour' },
      ],
      recipeYield: 2,
      shelfLifeDays: 3,
    });
    await db.insert(recipeIngredient).values([
      {
        id: 'latte-milk',
        recipeId: 'latte',
        ingredientId: 'milk',
        requiredQuantity: '200',
        sortOrder: 0,
      },
      {
        id: 'latte-matcha',
        recipeId: 'latte',
        ingredientId: 'matcha',
        requiredQuantity: '4',
        sortOrder: 5,
      },
    ]);
  });

  it('食材與選項都建好時，範本可以原樣匯入', async () => {
    await seedModifiers();
    await db.insert(ingredient).values({
      id: 'beans',
      organizationId: ORG,
      name: { 'zh-TW': '咖啡豆' },
      unitCode: 'GRM',
    });

    await expect(
      run(Buffer.from(service.template()), { dryRun: true }),
    ).resolves.toEqual({
      rows: [
        { row: 2, action: 'create', errors: [], name: '抹茶奶酪' },
        { row: 3, action: 'create', errors: [], name: '加濃縮' },
      ],
    });
  });

  it('dryRun 只回傳每列結果，不寫入', async () => {
    const { rows } = await run(
      csv(
        ['name.zh-TW', 'recipeYield', 'ingredients'],
        ['抹茶拿鐵', '3', '糖=1'],
        ['奶酪', '', '全脂牛奶=1'],
      ),
      { dryRun: true },
    );

    expect(rows).toEqual([
      {
        row: 2,
        name: '抹茶拿鐵',
        action: 'update',
        errors: [],
        removedIngredients: ['全脂牛奶', '抹茶粉'],
      },
      { row: 3, action: 'create', errors: [], name: '奶酪' },
    ]);
    expect(await db.select().from(recipe)).toMatchObject([
      { id: 'latte', recipeYield: 2 },
    ]);
    expect(await materialsOf('latte')).toHaveLength(2);
    expect(await audits()).toEqual([]);
  });

  it('新增食譜、材料與步驟，接受 CRLF、空白行與前後空白，並記錄異動', async () => {
    await run(
      csv(
        [
          'name.zh-TW',
          'recipeYield',
          'recipeYieldQuantity',
          'recipeYieldUnitCode',
          'ingredients',
          'recipeInstructions.zh-TW',
          'recipeInstructions.en',
        ],
        [
          ' 奶酪 ',
          '',
          '600',
          'GRM',
          ' 抹茶粉 = 12.5 \r\n\r\n全脂牛奶=500\n',
          '加熱\r\n\r\n 冷藏 ',
          'Heat\nChill',
        ],
      ),
    );

    const created = await recipeNamed('奶酪');
    expect(created).toMatchObject({
      menuItemId: null,
      organizationId: ORG,
      recipeInstructions: [
        { 'zh-TW': '加熱', en: 'Heat' },
        { 'zh-TW': '冷藏', en: 'Chill' },
      ],
      recipeYield: 1,
      recipeYieldQuantity: '600.000',
      recipeYieldUnitCode: 'GRM',
    });
    expect(await materialsOf(created.id)).toMatchObject([
      { ingredientId: 'matcha', requiredQuantity: '12.500', sortOrder: 0 },
      { ingredientId: 'milk', requiredQuantity: '500.000', sortOrder: 1 },
    ]);

    const logs = await audits();
    expect(logs).toHaveLength(3);
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'create',
          resource: 'recipe',
          resourceId: created.id,
        }),
        {
          action: 'update',
          resource: 'recipe',
          resourceId: created.id,
          resourceLabel: { 'zh-TW': '奶酪' },
          changes: {
            ingredientId: { before: null, after: 'matcha' },
            recipeId: { before: null, after: created.id },
            requiredQuantity: { before: null, after: '12.500' },
            sortOrder: { before: null, after: 0 },
          },
        },
      ]),
    );
  });

  it('同名更新時留白或缺少的欄位、譯文與材料都不改', async () => {
    await run(
      csv(
        [
          'name.zh-TW',
          'name.en',
          'recipeYield',
          'shelfLifeDays',
          'ingredients',
          'recipeInstructions.zh-TW',
        ],
        ['抹茶拿鐵', '', '3', '', '', '刷抹茶粉\n倒牛奶'],
      ),
    );

    expect(await db.select().from(recipe)).toMatchObject([
      {
        id: 'latte',
        name: { 'zh-TW': '抹茶拿鐵', en: 'Matcha Latte' },
        recipeInstructions: [
          { 'zh-TW': '刷抹茶粉', en: 'Whisk' },
          { 'zh-TW': '倒牛奶', en: 'Pour' },
        ],
        recipeYield: 3,
        shelfLifeDays: 3,
      },
    ]);
    expect(await materialsOf('latte')).toHaveLength(2);
    expect(await audits()).toMatchObject([
      { action: 'update', changes: { recipeYield: { before: 2, after: 3 } } },
    ]);
  });

  it('材料以檔案為準整份取代，刪除、更新與新增都記錄在食譜的異動', async () => {
    const file = csv(
      ['name.zh-TW', 'ingredients'],
      ['抹茶拿鐵', '抹茶粉=5\n糖=10'],
    );
    expect((await run(file, { dryRun: true })).rows).toMatchObject([
      { action: 'update', removedIngredients: ['全脂牛奶'] },
    ]);
    await run(file);

    const [matcha, sugar] = await materialsOf('latte');
    expect(matcha).toEqual({
      id: 'latte-matcha',
      ingredientId: 'matcha',
      requiredQuantity: '5.000',
      sortOrder: 5,
    });
    expect(sugar).toMatchObject({
      ingredientId: 'sugar',
      requiredQuantity: '10.000',
      sortOrder: 6,
    });

    const logs = await audits();
    expect(
      logs.map(({ action, resource, resourceId }) => [
        action,
        resource,
        resourceId,
      ]),
    ).toEqual(Array(3).fill(['update', 'recipe', 'latte']));
    expect(logs.map(({ changes }) => changes)).toEqual(
      expect.arrayContaining([
        {
          ingredientId: { before: 'milk', after: null },
          recipeId: { before: 'latte', after: null },
          requiredQuantity: { before: '200.000', after: null },
          sortOrder: { before: 0, after: null },
        },
        {
          ingredientId: { after: 'matcha' },
          requiredQuantity: { before: '4.000', after: '5.000' },
        },
        expect.objectContaining({
          ingredientId: { before: null, after: 'sugar' },
        }),
      ]),
    );
    expect(
      await db.select({ recordId: deletedRecord.recordId }).from(deletedRecord),
    ).toEqual([{ recordId: 'latte-milk' }]);
  });

  it('用量與順序相同時不動材料，順序不同時依檔案重排', async () => {
    const header = ['name.zh-TW', 'ingredients'];
    const before = await db.select().from(recipeIngredient);

    await run(csv(header, ['抹茶拿鐵', '全脂牛奶=200.0\n抹茶粉=4']));
    expect(await db.select().from(recipeIngredient)).toEqual(before);
    expect(await audits()).toEqual([]);

    await run(csv(header, ['抹茶拿鐵', '抹茶粉=4\n全脂牛奶=200']));
    expect(await materialsOf('latte')).toMatchObject([
      { id: 'latte-matcha', sortOrder: 0 },
      { id: 'latte-milk', sortOrder: 1 },
    ]);
    expect(await audits()).toHaveLength(2);
  });

  it('對不到、同名多筆、重複的食材與不合法的用量都算該列的錯誤，整個檔案不寫入', async () => {
    await db.insert(ingredient).values(
      ['ice-1', 'ice-2'].map((id) => ({
        id,
        organizationId: ORG,
        name: { 'zh-TW': '冰塊' },
        unitCode: 'GRM' as const,
      })),
    );
    const file = csv(
      ['name.zh-TW', 'ingredients'],
      ['新食譜', '全脂牛奶=1'],
      ['甲', '鮮奶油=1\n冰塊=1\n糖=1\n糖=2'],
      ['乙', '糖\n=1\n糖=\n糖=-1\n糖=1.2345\n糖=1g'],
    );

    expect(await errorsOf(file)).toEqual([
      [],
      [
        'ingredients:importIngredientNotFound',
        'ingredients:importIngredientAmbiguous',
        'ingredients:importIngredientDuplicated',
      ],
      Array(6).fill('ingredients:importIngredientLineInvalid'),
    ]);
    await expect(run(file)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'importRowsInvalid' }),
    });
    expect(await db.select().from(recipe)).toHaveLength(1);
  });

  it('步驟行數與繁體中文不同時算該欄的錯誤，也不默默丟掉既有譯文', async () => {
    expect(
      await errorsOf(
        csv(
          [
            'name.zh-TW',
            'recipeInstructions.zh-TW',
            'recipeInstructions.en',
            'recipeInstructions.ja',
          ],
          ['奶酪', '一\n二', 'one', '一\n二'],
          ['布丁', '', 'one', ''],
          ['抹茶拿鐵', '一\n二\n三', '', ''],
        ),
      ),
    ).toEqual([
      ['recipeInstructions.en:importInstructionCountMismatch'],
      ['recipeInstructions.en:importInstructionCountMismatch'],
      ['recipeInstructions.en:importInstructionCountMismatch'],
    ]);
  });

  it('來源食譜的產量單位要與食材相容，也不能使用自製的食材', async () => {
    await db.insert(recipe).values({
      id: 'syrup',
      organizationId: ORG,
      name: { 'zh-TW': '糖漿' },
      recipeYieldQuantity: '100',
      recipeYieldUnitCode: 'GRM',
    });
    await db
      .update(ingredient)
      .set({ recipeId: 'latte' })
      .where(eq(ingredient.id, 'sugar'));
    await db.insert(ingredient).values({
      id: 'syrup-ingredient',
      organizationId: ORG,
      name: { 'zh-TW': '糖漿' },
      unitCode: 'GRM',
      recipeId: 'syrup',
    });
    const header = [
      'name.zh-TW',
      'recipeYieldQuantity',
      'recipeYieldUnitCode',
      'ingredients',
    ];

    expect(
      await errorsOf(
        csv(
          header,
          ['抹茶拿鐵', '1', 'MLT', '糖漿=1'],
          ['糖漿', '200', 'GRM', '全脂牛奶=1'],
          ['一般食譜', '1', 'MLT', '糖漿=1'],
        ),
      ),
    ).toEqual([
      [
        'recipeYieldUnitCode:sourceRecipeUnitIncompatible',
        'ingredients:sourceRecipeNested',
      ],
      [],
      [],
    ]);
    expect(await errorsOf(csv(header, ['抹茶拿鐵', '1', '', '']))).toEqual([
      ['recipeYieldUnitCode:recipeYieldUnpaired'],
    ]);
  });

  it('綁定客製選項的食譜份量必須維持 1', async () => {
    await client.exec(`
      insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
      insert into catalog_modifier_group (id, display_name) values ('group', '{"zh-TW":"加料"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('shot', 'group', '{"zh-TW":"加濃"}');
      insert into modifier (id, menu_id, catalog_modifier_id) values ('shot', 'menu', 'shot');
    `);
    await db
      .update(recipe)
      .set({ modifierId: 'shot', recipeYield: 1 })
      .where(eq(recipe.id, 'latte'));
    const header = ['name.zh-TW', 'recipeYield'];

    expect(await errorsOf(csv(header, ['抹茶拿鐵', '2']))).toEqual([
      ['recipeYield:modifierRecipeYieldNotOne'],
    ]);
    expect(await errorsOf(csv(header, ['抹茶拿鐵', '']))).toEqual([[]]);
  });

  describe('modifier 欄', () => {
    const header = ['name.zh-TW', 'recipeYield', 'modifier'];

    beforeEach(seedModifiers);

    it('新增與更新的食譜都綁到本店的選項列，並記錄異動', async () => {
      const file = csv(
        header,
        ['抹茶拿鐵', '1', ' 加料 = 濃縮 '],
        ['奶蓋', '', '本店=奶蓋'],
      );

      expect((await run(file, { dryRun: true })).rows).toEqual([
        { row: 2, action: 'update', errors: [], name: '抹茶拿鐵' },
        { row: 3, action: 'create', errors: [], name: '奶蓋' },
      ]);
      expect(await storeModifiers()).toEqual([]);
      expect((await recipeNamed('抹茶拿鐵')).modifierId).toBeNull();

      await run(file);

      const modifiers = await storeModifiers();
      expect(modifiers).toHaveLength(2);
      const idOf = (catalogModifierId: string) =>
        modifiers.find(
          (row) =>
            row.menuId === 'menu' &&
            row.catalogModifierId === catalogModifierId,
        )!.id;
      expect(await recipeNamed('抹茶拿鐵')).toMatchObject({
        id: 'latte',
        modifierId: idOf('shot'),
        recipeYield: 1,
      });
      expect(await recipeNamed('奶蓋')).toMatchObject({
        modifierId: idOf('foam'),
        recipeYield: 1,
      });
      expect(
        (await audits()).find(({ action }) => action === 'update')?.changes,
      ).toEqual({
        modifierId: { before: null, after: idOf('shot') },
        recipeYield: { before: 2, after: 1 },
      });
    });

    it('留白或沒有這一欄時不改綁定，填同一個選項也不算異動，填別的選項則改綁', async () => {
      await run(csv(header, ['抹茶拿鐵', '1', '加料=濃縮']));
      const { modifierId } = await recipeNamed('抹茶拿鐵');
      await db.delete(auditLog);

      await run(csv(header, ['抹茶拿鐵', '', ' ']));
      await run(csv(['name.zh-TW'], ['抹茶拿鐵']));
      expect(
        (await run(csv(header, ['抹茶拿鐵', '', '加料=濃縮']))).rows[0],
      ).not.toHaveProperty('replacedModifier');
      expect(await recipeNamed('抹茶拿鐵')).toMatchObject({ modifierId });
      expect(await audits()).toEqual([]);

      const rebound = csv(header, ['抹茶拿鐵', '', '加料=珍珠']);
      expect((await run(rebound, { dryRun: true })).rows).toEqual([
        {
          row: 2,
          action: 'update',
          errors: [],
          name: '抹茶拿鐵',
          replacedModifier: '加料=濃縮',
        },
      ]);
      await run(rebound);
      const pearl = (await storeModifiers()).find(
        ({ catalogModifierId }) => catalogModifierId === 'pearl',
      )!;
      expect(await recipeNamed('抹茶拿鐵')).toMatchObject({
        modifierId: pearl.id,
      });
    });

    it('綁了選項的食譜不會再依名稱綁定品項', async () => {
      await client.exec(`
        insert into catalog_item (id, name) values ('pearl-item', '{"zh-TW":"珍珠"}');
        insert into menu_item (id, menu_id, catalog_item_id) values ('pearl-listing', 'menu', 'pearl-item');
      `);

      await run(csv(header, ['珍珠', '', '加料=珍珠']));

      expect(await recipeNamed('珍珠')).toMatchObject({
        menuItemId: null,
        modifierId: expect.any(String) as string,
      });
    });

    it('找不到、同名多個、別間門市獨家、檔案內重複與份量不是 1 都算該欄的錯誤', async () => {
      const file = csv(
        header,
        ['甲', '', '加料=椰果'],
        ['乙', '', '濃縮'],
        ['丙', '', '加料=仙草'],
        ['丁', '', '別店=芋圓'],
        ['戊', '', '加料=珍珠'],
        ['己', '', '加料=珍珠'],
        ['庚', '2', '加料=濃縮'],
        ['抹茶拿鐵', '', '本店=奶蓋'],
      );

      expect(await errorsOf(file)).toEqual([
        ['modifier:importModifierNotFound'],
        ['modifier:importModifierNotFound'],
        ['modifier:importModifierAmbiguous'],
        ['modifier:importModifierNotFound'],
        [],
        ['modifier:importModifierDuplicated'],
        ['modifier:modifierRecipeYieldNotOne'],
        ['modifier:modifierRecipeYieldNotOne'],
      ]);
      await expect(run(file)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'importRowsInvalid' }),
      });
      expect(await db.select().from(recipe)).toHaveLength(1);
      expect(await storeModifiers()).toEqual([]);
    });

    it('選項已有另一份食譜、食譜已綁品項或是來源食譜時不能綁定', async () => {
      await run(csv(header, ['濃縮', '', '加料=濃縮']));
      await client.exec(`
        insert into catalog_item (id, name) values ('latte-item', '{"zh-TW":"拿鐵"}');
        insert into menu_item (id, menu_id, catalog_item_id) values ('latte-listing', 'menu', 'latte-item');
      `);
      await db.insert(recipe).values([
        {
          id: 'bound',
          organizationId: ORG,
          name: { 'zh-TW': '已綁品項' },
          menuItemId: 'latte-listing',
        },
        {
          id: 'syrup',
          organizationId: ORG,
          name: { 'zh-TW': '糖漿' },
          recipeYieldQuantity: '100',
          recipeYieldUnitCode: 'GRM',
        },
      ]);
      await db
        .update(ingredient)
        .set({ recipeId: 'syrup' })
        .where(eq(ingredient.id, 'sugar'));

      expect(
        await errorsOf(
          csv(
            header,
            ['甲', '', '加料=濃縮'],
            ['已綁品項', '', '加料=珍珠'],
            ['糖漿', '', '本店=奶蓋'],
          ),
        ),
      ).toEqual([
        ['modifier:recipeModifierTaken'],
        ['modifier:recipeMenuItemAndModifier'],
        ['modifier:sourceRecipeHasModifier'],
      ]);
    });

    it.each([
      ['新增', '甲'],
      ['更新', '抹茶拿鐵'],
    ])('檢查後選項才被別的食譜綁走時，%s回報衝突', async (_, name) => {
      await run(csv(header, ['珍珠', '', '加料=珍珠']));
      const { modifierId } = await recipeNamed('珍珠');
      await db.update(recipe).set({ modifierId: null });
      const transaction = db.transaction.bind(db);
      const spy = vi
        .spyOn(db, 'transaction')
        .mockImplementationOnce(async (...args) => {
          await db
            .update(recipe)
            .set({ modifierId })
            .where(eq(recipe.name, { 'zh-TW': '珍珠' }));
          return transaction(...args);
        });

      await expect(
        run(csv(header, [name, '1', '加料=珍珠'])),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'recipeModifierTaken' }),
      });
      spy.mockRestore();
    });
  });

  it('新增與更新的食譜都依名稱自動綁定品項', async () => {
    await client.exec(`
      insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
      insert into catalog_item (id, name) values
        ('latte-item', '{"zh-TW":"抹茶拿鐵"}'),
        ('pudding-item', '{"zh-TW":"布丁"}');
      insert into menu_item (id, menu_id, catalog_item_id) values
        ('latte-item', 'menu', 'latte-item'),
        ('pudding-item', 'menu', 'pudding-item');
    `);

    await run(csv(['name.zh-TW'], ['抹茶拿鐵'], ['布丁']));

    expect(await recipeNamed('抹茶拿鐵')).toMatchObject({
      id: 'latte',
      menuItemId: 'latte-item',
    });
    expect(await recipeNamed('布丁')).toMatchObject({
      menuItemId: 'pudding-item',
    });
    expect(
      (await audits()).find(({ action }) => action === 'update')?.changes,
    ).toEqual({ menuItemId: { before: null, after: 'latte-item' } });
  });

  it.each([
    'menuItemId',
    'modifierId',
    'recipeInstructions',
    'recipeInstructions.fr',
  ])('範本以外的欄位 %s 都算錯誤', async (column) => {
    expect(await errorsOf(csv(['name.zh-TW', column], ['甲', 'x']))).toEqual([
      [`${column}:importValueInvalid`],
    ]);
  });

  it('沒有繁體中文名稱的列無法比對，算名稱的錯誤', async () => {
    expect(
      await errorsOf(csv(['name.zh-TW', 'name.en'], [' ', 'Latte'])),
    ).toEqual([['name:importValueRequired']]);
  });

  it('寫入途中失敗時整批回滾', async () => {
    await expect(
      run(
        csv(
          ['name.zh-TW', 'recipeYield', 'ingredients'],
          ['抹茶拿鐵', '3', '糖=1'],
          ['甲\u0000', '', ''],
        ),
      ),
    ).rejects.toThrow();

    expect(await db.select().from(recipe)).toMatchObject([
      { id: 'latte', recipeYield: 2 },
    ]);
    expect(await materialsOf('latte')).toHaveLength(2);
    expect(await audits()).toEqual([]);
    expect(await db.select().from(deletedRecord)).toEqual([]);
  });

  it('缺少新增、更新或刪除權限時拒絕需要它的檔案', async () => {
    const header = ['name.zh-TW', 'ingredients'];
    const cases = [
      [['甲', ''], { canCreate: false }],
      [['抹茶拿鐵', ''], { canUpdate: false }],
      [['抹茶拿鐵', '全脂牛奶=200'], { canDelete: false }],
      [['抹茶拿鐵', '全脂牛奶=200\n抹茶粉=4\n糖=1'], { canCreate: false }],
    ] as const;

    for (const [row, options] of cases)
      await expect(
        run(csv(header, [...row]), { dryRun: true, ...options }),
      ).rejects.toMatchObject({ status: 403 });
    await expect(
      run(csv(header, ['抹茶拿鐵', '全脂牛奶=1\n抹茶粉=4']), {
        dryRun: true,
        canCreate: false,
        canDelete: false,
      }),
    ).resolves.toMatchObject({ rows: [{ action: 'update' }] });
  });
});
