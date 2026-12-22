import type { ConfigService } from '@nestjs/config';

import { S3Client } from '@aws-sdk/client-s3';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import type { FilterOperator } from '../common/constants/pagination.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
} from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { imageVersion } from '../images/image-url.js';

import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { IngredientsService } from './ingredients.service.js';
import type { InventoryTransactionsService } from './inventory-transactions.service.js';

const ORG = 'org';

describe('IngredientsService.findAll lowStock', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: IngredientsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new IngredientsService(
      db as unknown as DrizzleDB,
      {} as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate ingredient, organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values(
      [
        { id: 'below', inventoryLevel: '100', lowStockThreshold: '500' },
        { id: 'equal', inventoryLevel: '500', lowStockThreshold: '500' },
        { id: 'above', inventoryLevel: '501', lowStockThreshold: '500' },
        { id: 'noThreshold', inventoryLevel: '0', lowStockThreshold: null },
      ].map((row, index) => ({
        ...row,
        name: { 'zh-TW': row.id },
        organizationId: ORG,
        sortOrder: index,
        unitCode: 'GRM' as const,
      })),
    );
  });

  it('只回傳庫存小於等於門檻的食材，未設門檻者不列入', async () => {
    const result = await service.findAll(ORG, { lowStock: 'true' });

    expect(result.data.map(({ id }) => id)).toEqual(['below', 'equal']);
    expect(result.total).toBe(2);
  });

  it('未帶 lowStock 時列出全部食材', async () => {
    const result = await service.findAll(ORG);

    expect(result.total).toBe(4);
  });
});

describe('IngredientsService.findAll name sort', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: IngredientsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new IngredientsService(
      db as unknown as DrizzleDB,
      {} as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values(
      [
        { id: 'zebra', name: { en: 'Zebra', 'zh-TW': '一' } },
        { id: 'apple', name: { en: 'Apple', 'zh-TW': '二' } },
        { id: 'untranslated', name: { 'zh-TW': '三' } },
      ].map((row) => ({
        ...row,
        organizationId: ORG,
        sortOrder: 0,
        unitCode: 'GRM' as const,
      })),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('依名稱排序時取目前語系的名稱', async () => {
    const result = await service.findAll(ORG, { sortBy: 'name' });

    expect(result.data.map(({ id }) => id)).toEqual([
      'zebra',
      'untranslated',
      'apple',
    ]);
  });

  it('排序欄位同值時依 id 排出固定順序，分頁不重複也不漏', async () => {
    const ids = [];
    for (const offset of [0, 1, 2])
      ids.push(
        ...(
          await service.findAll(ORG, { limit: 1, offset, sortBy: 'createdAt' })
        ).data.map(({ id }) => id),
      );

    expect(ids).toEqual(['apple', 'untranslated', 'zebra']);
  });

  it('目前語系沒有翻譯時以預設語系的名稱排序', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as I18nContext);

    const result = await service.findAll(ORG, {
      sortBy: 'name',
      sortDirection: 'desc',
    });

    expect(result.data.map(({ id }) => id)).toEqual([
      'untranslated',
      'zebra',
      'apple',
    ]);
  });
});

describe('IngredientsService name filter and purchasing fields', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: IngredientsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new IngredientsService(
      db as unknown as DrizzleDB,
      {} as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values(
      [
        { id: 'milk', name: { en: 'Whole Milk', 'zh-TW': '全脂牛奶' } },
        { id: 'beans', name: { en: 'Coffee Beans', 'zh-TW': '咖啡豆' } },
        { id: 'sugar', name: { 'zh-TW': '砂糖' } },
      ].map((row, index) => ({
        ...row,
        organizationId: ORG,
        sortOrder: index,
        unitCode: 'GRM' as const,
      })),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const quickSearch = async (quickFilterValue: string) =>
    (await service.findAll(ORG, { quickFilterValue })).data.map(({ id }) => id);

  const filterName = async (
    filterOperator: FilterOperator,
    filterValue?: string,
  ) =>
    (
      await service.findAll(ORG, {
        filterField: 'name',
        filterOperator,
        filterValue,
      })
    ).data.map(({ id }) => id);

  it.each(['zh', 'TW', 'en', '"'])(
    '快速搜尋 %s 不會因為語系鍵或 JSON 符號命中',
    async (value) => {
      expect(await quickSearch(value)).toEqual([]);
    },
  );

  it('快速搜尋以名稱片段命中中、英文名稱', async () => {
    expect(await quickSearch('牛奶')).toEqual(['milk']);
    expect(await quickSearch('bean')).toEqual(['beans']);
    expect(await quickSearch('e')).toEqual(['milk', 'beans']);
  });

  it('contains 只比對名稱', async () => {
    expect(await filterName('contains', 'zh')).toEqual([]);
    expect(await filterName('contains', '咖啡')).toEqual(['beans']);
  });

  it('equals 與 startsWith、endsWith 比對任一語系的完整名稱', async () => {
    expect(await filterName('equals', 'Coffee Beans')).toEqual(['beans']);
    expect(await filterName('equals', '砂糖')).toEqual(['sugar']);
    expect(await filterName('startsWith', 'Whole')).toEqual(['milk']);
    expect(await filterName('endsWith', '牛奶')).toEqual(['milk']);
  });

  it('否定的 operator 排除任一語系名稱命中的食材', async () => {
    expect(await filterName('doesNotContain', 'zh')).toEqual([
      'milk',
      'beans',
      'sugar',
    ]);
    expect(await filterName('doesNotContain', 'Milk')).toEqual([
      'beans',
      'sugar',
    ]);
    expect(await filterName('doesNotEqual', '砂糖')).toEqual(['milk', 'beans']);
  });

  it('沒有採購權限時查詢單一食材不帶採購欄位', async () => {
    await client.query(
      `update ingredient set price = 100, eligible_quantity = 1000, eligible_quantity_unit_code = 'GRM', url = 'https://example.com' where id = 'milk'`,
    );

    const visible = await service.findOne('milk');
    const hidden = await service.findOne('milk', false);

    expect(visible).toMatchObject({
      price: '100.00',
      url: 'https://example.com',
    });
    for (const field of [
      'price',
      'supplierId',
      'supplierName',
      'unitPrice',
      'url',
    ])
      expect(hidden[field as keyof typeof hidden], field).toBeUndefined();
    expect(hidden).toMatchObject({ id: 'milk', priceCurrency: 'TWD' });
  });

  it('沒有採購權限時依採購欄位排序或篩選回 403 forbidden', async () => {
    await expect(
      service.findAll(ORG, { sortBy: 'price' }, false),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
    await expect(
      service.findAll(
        ORG,
        {
          filterField: 'supplierName',
          filterOperator: 'equals',
          filterValue: 'x',
        },
        false,
      ),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
  });
});

describe('IngredientsService remove', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: IngredientsService;

  const inUse = {
    response: { code: 'ingredientInUse' },
    status: 409,
  };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new IngredientsService(
      db as unknown as DrizzleDB,
      {} as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate ingredient, recipe, organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(ingredient).values(
      ['milk', 'sugar'].map((id, index) => ({
        id,
        name: { 'zh-TW': id },
        organizationId: ORG,
        sortOrder: index,
        unitCode: 'GRM' as const,
      })),
    );
    await db
      .insert(recipe)
      .values({ id: 'latte', name: { 'zh-TW': '拿鐵' }, organizationId: ORG });
    await db.insert(recipeIngredient).values({
      id: 'latteMilk',
      recipeId: 'latte',
      ingredientId: 'milk',
      requiredQuantity: '200',
    });
  });

  it('刪除仍被食譜使用的食材回 409 ingredientInUse', async () => {
    await expect(service.remove('milk')).rejects.toMatchObject(inUse);
  });

  it('批次刪除含仍被食譜使用的食材時回 409 ingredientInUse', async () => {
    await expect(
      service.removeMany(ORG, ['sugar', 'milk']),
    ).rejects.toMatchObject(inUse);
    expect(
      (await client.query('select id from ingredient order by id')).rows,
    ).toEqual([{ id: 'milk' }, { id: 'sugar' }]);
  });
});

describe('IngredientsService unlimitedStock', () => {
  let client: PGlite;
  let service: IngredientsService;

  const dto = {
    eligibleQuantity: '1000',
    eligibleQuantityUnitCode: 'KGM' as const,
    name: { 'zh-TW': '水' },
    price: '12.08',
    unitCode: 'GRM' as const,
  };

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ('${ORG}', 'biru', 'biru', now(), 'TW', '中壢區', '桃園市', '中正路')`,
    );
    service = new IngredientsService(
      db as unknown as DrizzleDB,
      { notifyLowStock: () => {} } as unknown as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('預設追蹤庫存', async () => {
    const created = await service.create(ORG, {
      ...dto,
      lowStockThreshold: '100',
    });

    expect(created.unlimitedStock).toBe(false);
    expect(created.lowStockThreshold).toBe('100.000');
  });

  it('開過不限量再改回追蹤時，警示量與庫存都保留', async () => {
    const { id } = await service.create(ORG, {
      ...dto,
      lowStockThreshold: '100',
    });
    await client.query(
      `update ingredient set inventory_level = 500 where id = '${id}'`,
    );

    const unlimited = await service.update(id, { unlimitedStock: true });
    expect(unlimited.lowStockThreshold).toBe('100.000');

    const tracked = await service.update(id, { unlimitedStock: false });
    expect(tracked.unlimitedStock).toBe(false);
    expect(tracked.lowStockThreshold).toBe('100.000');
    expect(tracked.inventoryLevel).toBe('500.000');
  });

  it('既有的毫升食材不帶單位更新時照舊接受，單位不變', async () => {
    const { id } = await service.create(ORG, {
      ...dto,
      name: { 'zh-TW': '牛奶' },
    });
    await client.query(
      `update ingredient set unit_code = 'MLT', eligible_quantity_unit_code = 'LTR' where id = '${id}'`,
    );

    const updated = await service.update(id, {
      eligibleQuantity: '936',
      eligibleQuantityUnitCode: 'MLT',
      price: '90',
    });

    expect(updated).toMatchObject({
      eligibleQuantityUnitCode: 'MLT',
      price: '90.00',
      unitCode: 'MLT',
    });
  });

  it('既有的毫升自製食材沿用毫升的來源食譜時可以更新', async () => {
    await client.query(
      `insert into recipe (id, organization_id, name, recipe_yield, recipe_yield_quantity, recipe_yield_unit_code) values ('syrup-recipe', '${ORG}', '{"zh-TW":"糖漿"}', 1, 1000, 'MLT')`,
    );
    await client.query(
      `insert into ingredient (id, organization_id, name, unit_code, recipe_id) values ('syrup', '${ORG}', '{"zh-TW":"糖漿"}', 'MLT', 'syrup-recipe')`,
    );

    const updated = await service.update('syrup', {
      note: '冷藏',
      recipeId: 'syrup-recipe',
    });

    expect(updated).toMatchObject({ note: '冷藏', unitCode: 'MLT' });
  });

  it('不限量的食材不列入低庫存篩選', async () => {
    const { id } = await service.create(ORG, {
      ...dto,
      lowStockThreshold: '100',
      name: { 'zh-TW': '低庫存但不限量' },
      unlimitedStock: true,
    });

    const { data } = await service.findAll(ORG, { lowStock: 'true' });

    expect(data.map((row) => row.id)).not.toContain(id);
  });

  it('不限量的食材依庫存排序時視為最大，篩選與搜尋不比對留存的庫存與警示量', async () => {
    const brand = '排序';
    const create = (unlimitedStock: boolean, lowStockThreshold: string) =>
      service.create(ORG, { ...dto, brand, lowStockThreshold, unlimitedStock });
    const unlimited = await create(true, '4567');
    const tracked = await create(false, '10');
    const ids = [unlimited.id, tracked.id];
    const idsOf = async (
      query: Parameters<IngredientsService['findAll']>[1],
    ) => {
      const { data } = await service.findAll(ORG, { limit: 100, ...query });
      return data.map(({ id }) => id).filter((id) => ids.includes(id));
    };

    expect(
      await idsOf({ sortBy: 'inventoryLevel', sortDirection: 'asc' }),
    ).toEqual([tracked.id, unlimited.id]);
    expect(
      await idsOf({ sortBy: 'inventoryLevel', sortDirection: 'desc' }),
    ).toEqual([unlimited.id, tracked.id]);
    expect(
      await idsOf({ sortBy: 'lowStockThreshold', sortDirection: 'desc' }),
    ).toEqual([tracked.id, unlimited.id]);
    expect(
      await idsOf({
        filterField: 'inventoryLevel',
        filterOperator: '<=',
        filterValue: '0',
      }),
    ).toEqual([tracked.id]);
    expect(await idsOf({ quickFilterValue: '4567' })).toEqual([]);
  });
});

describe('IngredientsService labels', () => {
  let client: PGlite;
  let service: IngredientsService;

  const dto = {
    eligibleQuantity: '1',
    eligibleQuantityUnitCode: 'KGM' as const,
    name: { 'zh-TW': '冷藏切片培根' },
    price: '320',
    unitCode: 'GRM' as const,
  };

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ('${ORG}', 'biru', 'biru', now(), 'TW', '大園區', '桃園市', '中正東路一段')`,
    );
    service = new IngredientsService(
      db as unknown as DrizzleDB,
      { notifyLowStock: () => {} } as unknown as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('沒帶標示時為預設值', async () => {
    const created = await service.create(ORG, dto);

    expect(created).toMatchObject({
      allergens: [],
      animalOrigins: null,
      containsEgg: false,
      containsFivePungent: false,
      containsMeat: false,
      containsMilk: false,
      geneticallyModified: false,
    });
  });

  it('新增、查詢與列表都帶標示', async () => {
    const labels = {
      allergens: ['Milk', 'Soybean'] as const,
      animalOrigins: { pork: ['US', 'CA'] },
      containsMeat: true,
      geneticallyModified: true,
    };
    const { id } = await service.create(ORG, {
      ...dto,
      ...labels,
      allergens: [...labels.allergens],
    });

    const expected = { ...labels, allergens: [...labels.allergens] };
    expect(await service.findOne(id, false)).toMatchObject(expected);
    const { data } = await service.findAll(ORG);
    expect(data.find((row) => row.id === id)).toMatchObject(expected);
  });

  it('更新只改有帶的標示，產地清空時存成 null', async () => {
    const { id } = await service.create(ORG, {
      ...dto,
      animalOrigins: { pork: ['US'] },
      containsMeat: true,
    });

    const updated = await service.update(id, {
      animalOrigins: { pork: ['US'], beef: ['AU'] },
    });
    expect(updated).toMatchObject({
      animalOrigins: { pork: ['US'], beef: ['AU'] },
      containsMeat: true,
    });

    expect(await service.update(id, { animalOrigins: {} })).toMatchObject({
      animalOrigins: null,
    });
  });

  it('標示全是預設值的列為沒填，填了任一項就不是；自製半成品不列', async () => {
    const missing = await service.create(ORG, dto);
    expect(missing.labelsMissing).toBe(true);
    const filled = await Promise.all(
      [
        { allergens: ['Milk' as const] },
        { animalOrigins: { beef: ['AU'] } },
        { containsEgg: true },
        { containsFivePungent: true },
        { containsMeat: true },
        { containsMilk: true },
        { geneticallyModified: true },
      ].map((labels) => service.create(ORG, { ...dto, ...labels })),
    );
    await client.query(
      `insert into recipe (id, organization_id, name, recipe_yield_quantity, recipe_yield_unit_code) values ('sauce', $1, '{"zh-TW":"紅醬"}', 100, 'GRM')`,
      [ORG],
    );
    const sourced = await service.create(ORG, {
      name: { 'zh-TW': '紅醬' },
      unitCode: 'GRM',
      recipeId: 'sauce',
    });

    const listed = await service.findAll(ORG, {
      labelsMissing: 'true',
      limit: 100,
    });
    const ids = listed.data.map(({ id }) => id);
    expect(listed.data.every((row) => row.labelsMissing)).toBe(true);
    expect(ids).toContain(missing.id);
    for (const row of [...filled, sourced]) {
      expect(row.labelsMissing).toBe(false);
      expect(ids).not.toContain(row.id);
    }

    const updated = await service.update(missing.id, { containsMilk: true });
    expect(updated.labelsMissing).toBe(false);
    expect((await service.findOne(missing.id)).labelsMissing).toBe(false);
  });
});

describe('IngredientsService image', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const PUBLIC_URL = 'https://images.example.com/storage/v1/object/public/biru';
  const S3_ENV: Record<string, string> = {
    S3_ENDPOINT: 'https://project.storage.supabase.co/storage/v1/s3',
    S3_REGION: 'ap-northeast-1',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret',
    S3_BUCKET: 'biru-images',
    S3_PUBLIC_URL: PUBLIC_URL,
  };
  const dto = { name: { 'zh-TW': '牛奶' }, unitCode: 'GRM' as const };

  const serviceWith = (env: Record<string, string> = {}) =>
    new IngredientsService(
      db as unknown as DrizzleDB,
      { notifyLowStock: () => {} } as unknown as InventoryTransactionsService,
      new IngredientPriceHistoryService(db as unknown as DrizzleDB),
      new ImageStorageService({
        get: (key: string) => env[key],
      } as unknown as ConfigService),
    );

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('沒有物件儲存時保留 data URL，並同時回傳 image 與 imageUrl', async () => {
    const service = serviceWith();
    const { id, image, imageUrl } = await service.create(ORG, {
      ...dto,
      image: PNG,
    });
    const expected = `/api/images/ingredient/${id}/${imageVersion(PNG)}.png`;

    expect({ image, imageUrl }).toEqual({ image: PNG, imageUrl: expected });
    expect(await service.findOne(id)).toMatchObject({
      image: PNG,
      imageUrl: expected,
    });
    expect(
      (await service.findAll(ORG)).data.find((row) => row.id === id),
    ).toMatchObject({ image: PNG, imageUrl: expected });
  });

  it('設定物件儲存時上傳到 ingredient 前綴，image 與 imageUrl 都是儲存網址', async () => {
    const send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({} as never);
    const service = serviceWith(S3_ENV);
    const stored = `${PUBLIC_URL}/ingredient/${imageVersion(PNG)}.png`;

    const created = await service.create(ORG, { ...dto, image: PNG });
    expect(created).toMatchObject({ image: stored, imageUrl: stored });

    const { id } = await service.create(ORG, dto);
    expect(await service.update(id, { image: PNG })).toMatchObject({
      image: stored,
      imageUrl: stored,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('不是自家儲存的網址以 imageUrlNotAllowed 拒絕，原圖不變', async () => {
    const service = serviceWith(S3_ENV);
    const { id } = await service.create(ORG, dto);

    await expect(
      service.update(id, { image: 'https://example.com/ingredient/a.png' }),
    ).rejects.toMatchObject({ response: { code: 'imageUrlNotAllowed' } });
    expect((await service.findOne(id)).image).toBeNull();
  });

  it('更新沒送圖片時保留原圖', async () => {
    const service = serviceWith();
    const { id } = await service.create(ORG, { ...dto, image: PNG });

    expect(await service.update(id, { note: '鮮奶' })).toMatchObject({
      image: PNG,
      note: '鮮奶',
    });
  });
});
