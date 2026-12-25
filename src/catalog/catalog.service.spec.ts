import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PGlite } from '@electric-sql/pglite';
import { asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { from, lastValueFrom } from 'rxjs';

import {
  FakeImageStorageService,
  FakeMediaStorageService,
  storedImageUrl,
  storedMediaUrl,
} from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import { AuditInterceptor } from '../common/interceptors/audit.interceptor.js';
import { auditLog } from '../db/schema/audit.js';
import {
  catalogItem,
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemComboGroup,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogMedia,
  catalogModifier,
  catalogModifierGroup,
  catalogModifierRule,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { recipe } from '../db/schema/inventory.js';
import {
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
} from '../db/schema/menus.js';
import { prepaidPlan } from '../db/schema/prepaid-plans.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { badRequestError as imageError } from '../images/image-errors.js';
import type { ImageKind } from '../images/image-url.js';

import { AdminCatalogController } from './admin-catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import type {
  CatalogMediaDto,
  CatalogMediaResponseDto,
} from './dto/catalog-media.dto.js';

const ORG = 'org';
const OTHER_ORG = 'other-org';

const name = (text: string) => ({ 'zh-TW': text });

describe('CatalogService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CatalogService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CatalogService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
    );
    for (const [id, slug] of [
      [ORG, 'biru'],
      [OTHER_ORG, 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    await db.insert(menu).values([
      { id: 'menu', organizationId: ORG, name: name('菜單') },
      { id: 'other-menu', organizationId: OTHER_ORG, name: name('菜單') },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await db.delete(recipe);
    await db.delete(menuSection);
    await db.delete(menuItem);
    await db.delete(catalogItem);
    await db.delete(catalogSection);
    await db.insert(catalogSection).values([
      { id: 'drinks', name: name('飲品'), sortOrder: 0 },
      {
        id: 'coffee',
        name: name('咖啡'),
        parentCatalogSectionId: 'drinks',
        sortOrder: 1,
      },
      {
        id: 'local',
        ownerOrganizationId: ORG,
        name: name('本店限定'),
        sortOrder: 0,
      },
      {
        id: 'other-local',
        ownerOrganizationId: OTHER_ORG,
        name: name('他店限定'),
        sortOrder: 0,
      },
    ]);
  });

  const errorCode = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error: { getResponse: () => { code: string } }) =>
        error.getResponse().code,
    );

  const audited = <T>(
    handlerName: keyof AdminCatalogController,
    method: string,
    params: Record<string, string>,
    run: () => Promise<T>,
  ): Promise<T> => {
    const request = {
      body: {},
      method,
      params,
      user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
    };
    const handler: unknown = Reflect.get(
      AdminCatalogController.prototype,
      handlerName,
    );
    const context = {
      getClass: () => AdminCatalogController,
      getHandler: () => handler,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    return lastValueFrom(
      new AuditInterceptor(
        new Reflector(),
        db as unknown as DrizzleDB,
      ).intercept(context, { handle: () => from(run()) }),
    ) as Promise<T>;
  };

  const parentOf = async (id: string) =>
    (
      await db
        .select({ parent: catalogSection.parentCatalogSectionId })
        .from(catalogSection)
        .where(eq(catalogSection.id, id))
    )[0]?.parent;

  describe('createSection', () => {
    it('建立品牌分類，排在品牌分類最前面，不動獨家分類的順序', async () => {
      const created = await service.createSection({
        name: name('甜點'),
        parentCatalogSectionId: 'drinks',
      });

      expect(created).toMatchObject({
        ownerOrganizationId: null,
        parentCatalogSectionId: 'drinks',
        sortOrder: 0,
      });
      const rows = await db
        .select({
          id: catalogSection.id,
          sortOrder: catalogSection.sortOrder,
        })
        .from(catalogSection)
        .orderBy(asc(catalogSection.id));
      expect(
        Object.fromEntries(rows.map((row) => [row.id, row.sortOrder])),
      ).toEqual({
        [created.id]: 0,
        coffee: 2,
        drinks: 1,
        local: 0,
        'other-local': 0,
      });
    });

    it('品牌分類的上層不能是獨家分類', async () => {
      expect(
        await errorCode(
          service.createSection({
            name: name('甜點'),
            parentCatalogSectionId: 'local',
          }),
        ),
      ).toBe('parentCatalogSectionOwnerMismatch');
    });

    it('上層分類不存在時回找不到', async () => {
      expect(
        await errorCode(
          service.createSection({
            name: name('甜點'),
            parentCatalogSectionId: 'missing',
          }),
        ),
      ).toBe('parentCatalogSectionNotFound');
    });
  });

  describe('updateSection', () => {
    it('設定與清除員工福利分類，其他欄位的更新不會動到它', async () => {
      const benefitOf = async (id: string) =>
        (await service.section(id)).staffBenefit;

      await service.updateSection('drinks', { staffBenefit: 'drink' });
      await service.updateSection('drinks', { name: name('飲料') });
      expect(await benefitOf('drinks')).toBe('drink');

      await service.updateSection('drinks', { staffBenefit: null });
      expect(await benefitOf('drinks')).toBeNull();
    });

    it('獨家分類的上層可以是品牌分類或同門市的獨家分類', async () => {
      await service.updateSection('local', {
        parentCatalogSectionId: 'drinks',
      });
      expect(await parentOf('local')).toBe('drinks');

      await db.insert(catalogSection).values({
        id: 'local-child',
        ownerOrganizationId: ORG,
        name: name('本店子分類'),
      });
      await service.updateSection('local-child', {
        parentCatalogSectionId: 'local',
      });
      expect(await parentOf('local-child')).toBe('local');
    });

    it('獨家分類的上層不能是他店的獨家分類', async () => {
      expect(
        await errorCode(
          service.updateSection('local', {
            parentCatalogSectionId: 'other-local',
          }),
        ),
      ).toBe('parentCatalogSectionOwnerMismatch');
    });

    it('品牌分類的上層不能是獨家分類', async () => {
      expect(
        await errorCode(
          service.updateSection('coffee', { parentCatalogSectionId: 'local' }),
        ),
      ).toBe('parentCatalogSectionOwnerMismatch');
    });

    it('不能把自己或子孫設為上層', async () => {
      await db.insert(catalogSection).values({
        id: 'espresso',
        name: name('義式'),
        parentCatalogSectionId: 'coffee',
      });

      expect(
        await errorCode(
          service.updateSection('drinks', { parentCatalogSectionId: 'drinks' }),
        ),
      ).toBe('parentCatalogSectionSelf');
      expect(
        await errorCode(
          service.updateSection('drinks', {
            parentCatalogSectionId: 'espresso',
          }),
        ),
      ).toBe('parentCatalogSectionDescendant');
      expect(await parentOf('drinks')).toBeNull();
    });

    it('設為 null 移到最上層', async () => {
      await service.updateSection('coffee', { parentCatalogSectionId: null });

      expect(await parentOf('coffee')).toBeNull();
    });

    it('分類不存在時回找不到', async () => {
      expect(
        await errorCode(service.updateSection('missing', { name: name('x') })),
      ).toBe('catalogSectionNotFound');
    });
  });

  describe('deleteSection', () => {
    it('還有子分類時拒絕', async () => {
      expect(await errorCode(service.deleteSection('drinks'))).toBe(
        'catalogSectionHasSubsections',
      );
    });

    it('還有品項時拒絕', async () => {
      await db.insert(catalogItem).values({
        id: 'latte',
        catalogSectionId: 'coffee',
        name: name('拿鐵'),
      });

      expect(await errorCode(service.deleteSection('coffee'))).toBe(
        'catalogSectionHasItems',
      );
    });

    it('連同門市分類設定列一起刪', async () => {
      await db.insert(menuSection).values({
        id: 'menu-coffee',
        menuId: 'menu',
        catalogSectionId: 'coffee',
      });

      expect(await service.deleteSection('coffee')).toMatchObject({
        id: 'coffee',
      });
      expect(await parentOf('coffee')).toBeUndefined();
      expect(await db.select().from(menuSection)).toEqual([]);
    });

    it('分類不存在時回找不到', async () => {
      expect(await errorCode(service.deleteSection('missing'))).toBe(
        'catalogSectionNotFound',
      );
    });
  });

  it('reorderSections 依傳入順序重排', async () => {
    await service.reorderSections(['coffee', 'drinks']);

    expect(
      (await service.sections())
        .filter(({ ownerOrganizationId }) => ownerOrganizationId === null)
        .map(({ id, sortOrder }) => [id, sortOrder]),
    ).toEqual([
      ['coffee', 0],
      ['drinks', 1],
    ]);
  });

  it('reorderSections 不動獨家分類，列表品牌分類在前', async () => {
    await service.reorderSections(['other-local', 'local', 'coffee', 'drinks']);

    expect(
      (await service.sections()).map(({ id, sortOrder }) => [id, sortOrder]),
    ).toEqual([
      ['coffee', 0],
      ['drinks', 1],
      ['local', 0],
      ['other-local', 0],
    ]);
  });

  it('sections 原樣回傳漏網的 data URL', async () => {
    await db
      .update(catalogSection)
      .set({ image: 'data:image/png;base64,AAAA' })
      .where(eq(catalogSection.id, 'drinks'));

    const drinks = (await service.sections()).find(({ id }) => id === 'drinks');
    expect(drinks?.image).toBe('data:image/png;base64,AAAA');
  });

  describe('圖片只收自家網址', () => {
    beforeEach(async () => {
      await db.insert(catalogItem).values({
        id: 'pictured',
        catalogSectionId: 'drinks',
        name: name('拿鐵'),
      });
      await db
        .insert(catalogModifierGroup)
        .values({ id: 'pictured-group', displayName: name('加料') });
    });

    afterEach(async () => {
      await db
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, 'pictured-group'));
    });

    it.each<[string, ImageKind, (image: string) => Promise<unknown>]>([
      [
        '新增分類',
        'catalogSection',
        (image) => service.createSection({ name: name('甜點'), image }),
      ],
      [
        '更新分類',
        'catalogSection',
        (image) => service.updateSection('drinks', { image }),
      ],
      [
        '新增品項',
        'catalogItem',
        (image) => service.createItem('drinks', { name: name('摩卡'), image }),
      ],
      [
        '更新品項',
        'catalogItem',
        (image) => service.updateItem('pictured', { image }),
      ],
      [
        '新增選項',
        'catalogModifier',
        (image) =>
          service.createModifier('pictured-group', {
            displayName: name('珍珠'),
            image,
          }),
      ],
    ])('%s只收 %s 的上傳網址', async (_label, kind, write) => {
      for (const rejected of [
        storedImageUrl('menu'),
        'https://example.com/a.png',
        'data:image/webp;base64,UklGRg==',
      ])
        expect(await errorCode(write(rejected))).toBe('imageUrlNotAllowed');

      const image = storedImageUrl(kind);
      expect(await write(image)).toMatchObject({ image });
    });
  });

  describe('media', () => {
    const photo = (version: string) => storedImageUrl('catalogMedia', version);
    const upload = (...versions: string[]) =>
      versions.map((version) => ({ image: photo(version) }));
    const urls = ({ media }: { media: { imageUrl: string }[] }) =>
      media.map(({ imageUrl }) => imageUrl);

    beforeEach(async () => {
      await db.insert(catalogItem).values({
        id: 'pictured',
        catalogSectionId: 'drinks',
        name: name('拿鐵'),
        image: storedImageUrl('catalogItem'),
      });
      await db
        .insert(catalogModifierGroup)
        .values({ id: 'pictured-group', displayName: name('配料') });
      await db.insert(catalogModifier).values({
        id: 'pictured-pearl',
        catalogModifierGroupId: 'pictured-group',
        displayName: name('珍珠'),
        image: storedImageUrl('catalogModifier'),
      });
    });

    afterEach(async () => {
      await db
        .delete(catalogModifierGroup)
        .where(eq(catalogModifierGroup.id, 'pictured-group'));
    });

    it('品項與選項建立時依傳入順序存圖片，讀取與列表都依順序回傳', async () => {
      const expected = [photo('b'), photo('a')];
      const item = await service.createItem('drinks', {
        name: name('摩卡'),
        image: storedImageUrl('catalogItem'),
        media: upload('b', 'a'),
      });
      const pearl = await service.createModifier('pictured-group', {
        displayName: name('椰果'),
        image: storedImageUrl('catalogModifier'),
        media: upload('b', 'a'),
      });

      expect(urls(item)).toEqual(expected);
      expect(urls(await service.item(item.id))).toEqual(expected);
      expect(
        (await service.items('drinks')).map((row) => [row.id, urls(row)]),
      ).toEqual([
        [item.id, expected],
        ['pictured', []],
      ]);
      expect(urls(pearl)).toEqual(expected);
      expect(urls(await service.modifier(pearl.id))).toEqual(expected);
      expect(
        (await service.modifiers('pictured-group')).map((row) => [
          row.id,
          urls(row),
        ]),
      ).toEqual([
        [pearl.id, expected],
        ['pictured-pearl', []],
      ]);
    });

    it.each<
      [
        string,
        (
          media?: { image: string }[],
        ) => Promise<{ media: { id: string; imageUrl: string }[] }>,
      ]
    >([
      ['品項', (media) => service.updateItem('pictured', { media })],
      ['選項', (media) => service.updateModifier('pictured-pearl', { media })],
    ])(
      '%s整組取代圖片並保留沒移除的列，沒送時不動，空陣列才清除',
      async (_label, update) => {
        const before = (await update(upload('a', 'b', 'c'))).media;

        const { media } = await update(upload('c', 'd', 'a'));

        expect(urls({ media })).toEqual([photo('c'), photo('d'), photo('a')]);
        expect([media[0].id, media[2].id]).toEqual([
          before[2].id,
          before[0].id,
        ]);
        expect((await update()).media).toEqual(media);
        expect((await update([])).media).toEqual([]);
      },
    );

    it.each<
      [
        string,
        string,
        (fields: {
          image?: string;
          media?: { image: string }[];
        }) => Promise<{ media: { imageUrl: string }[] }>,
      ]
    >([
      [
        '品項',
        storedImageUrl('catalogItem'),
        (fields) => service.updateItem('pictured', fields),
      ],
      [
        '選項',
        storedImageUrl('catalogModifier'),
        (fields) => service.updateModifier('pictured-pearl', fields),
      ],
    ])('%s的封面可以和媒體互換', async (_label, cover, update) => {
      await update({ media: upload('a') });

      const swapped = await update({
        image: photo('a'),
        media: [{ image: cover }],
      });

      expect(swapped).toMatchObject({ image: photo('a') });
      expect(urls(swapped)).toEqual([cover]);
    });

    it('不收其他種類或外部的圖片網址', async () => {
      for (const image of [
        storedImageUrl('banner'),
        'https://example.com/a.png',
      ]) {
        const media = [{ image }];
        expect(await errorCode(service.updateItem('pictured', { media }))).toBe(
          'imageUrlNotAllowed',
        );
        expect(
          await errorCode(service.updateModifier('pictured-pearl', { media })),
        ).toBe('imageUrlNotAllowed');
      }
      expect(await db.select().from(catalogMedia)).toEqual([]);
    });

    it.each<
      [
        string,
        (
          media?: CatalogMediaDto[],
        ) => Promise<{ media: CatalogMediaResponseDto[] }>,
      ]
    >([
      ['品項', (media) => service.updateItem('pictured', { media })],
      ['選項', (media) => service.updateModifier('pictured-pearl', { media })],
    ])(
      '%s存影片與 3D 模型，換預覽圖或排序時仍是同一筆，檔案只檢查一次',
      async (_label, update) => {
        const checked = vi.spyOn(
          FakeMediaStorageService.prototype,
          'requireUploaded',
        );
        const video = {
          type: 'video' as const,
          image: photo('video'),
          url: storedMediaUrl('video'),
        };
        const model = {
          type: 'model' as const,
          image: photo('model'),
          url: storedMediaUrl('model'),
        };

        try {
          const { media: created } = await update([
            video,
            { image: photo('a') },
            model,
          ]);
          expect(created).toMatchObject([
            { type: 'video', imageUrl: video.image, url: video.url },
            { type: 'image', imageUrl: photo('a'), url: null },
            { type: 'model', imageUrl: model.image, url: model.url },
          ]);

          const { media: reordered } = await update([
            model,
            { ...video, image: photo('retaken') },
          ]);
          expect(reordered).toEqual([
            created[2],
            { ...created[0], imageUrl: photo('retaken') },
          ]);
          expect(checked.mock.calls).toEqual([
            ['video', video.url],
            ['model', model.url],
          ]);
        } finally {
          checked.mockRestore();
        }
      },
    );

    it('檔案沒通過檢查，或圖片帶了檔案網址時不儲存', async () => {
      const checked = vi
        .spyOn(FakeMediaStorageService.prototype, 'requireUploaded')
        .mockRejectedValue(imageError('mediaFileInvalid'));
      const video = { image: photo('a'), url: storedMediaUrl('video') };

      try {
        for (const [type, code] of [
          ['video', 'mediaFileInvalid'],
          ['image', 'mediaUrlNotAllowed'],
        ] as const) {
          const media = [{ ...video, type }];
          expect(
            await errorCode(service.updateItem('pictured', { media })),
          ).toBe(code);
          expect(
            await errorCode(
              service.updateModifier('pictured-pearl', { media }),
            ),
          ).toBe(code);
        }
        expect(await db.select().from(catalogMedia)).toEqual([]);
      } finally {
        checked.mockRestore();
      }
    });

    it('有圖片時不能沒有封面，也不留下任何變更', async () => {
      expect(
        await errorCode(
          service.createItem('drinks', {
            name: name('摩卡'),
            media: upload('a'),
          }),
        ),
      ).toBe('catalogMediaCoverRequired');
      expect(
        await errorCode(
          service.createModifier('pictured-group', {
            displayName: name('椰果'),
            media: upload('a'),
          }),
        ),
      ).toBe('catalogMediaCoverRequired');

      await service.updateItem('pictured', { media: upload('a') });
      await service.updateModifier('pictured-pearl', { media: upload('a') });
      expect(
        await errorCode(service.updateItem('pictured', { image: null })),
      ).toBe('catalogMediaCoverRequired');
      expect(
        await errorCode(
          service.updateModifier('pictured-pearl', { image: null }),
        ),
      ).toBe('catalogMediaCoverRequired');
      expect(await service.item('pictured')).toMatchObject({
        image: storedImageUrl('catalogItem'),
      });

      expect(
        await service.updateItem('pictured', { image: null, media: [] }),
      ).toMatchObject({ image: null, media: [] });
    });

    it('刪除品項或選項時連帶刪除圖片並回傳原本的圖片', async () => {
      await service.updateItem('pictured', { media: upload('a') });
      await service.updateModifier('pictured-pearl', { media: upload('b') });

      expect(urls(await service.deleteItem('pictured'))).toEqual([photo('a')]);
      expect(urls(await service.deleteModifier('pictured-pearl'))).toEqual([
        photo('b'),
      ]);
      expect(await db.select().from(catalogMedia)).toEqual([]);
    });

    it.each([
      [
        'catalogItem',
        'pictured',
        'updateItem',
        'catalogItemId',
        (media: { image: string }[]) =>
          service.updateItem('pictured', { media }),
      ],
      [
        'catalogModifier',
        'pictured-pearl',
        'updateModifier',
        'catalogModifierId',
        (media: { image: string }[]) =>
          service.updateModifier('pictured-pearl', { media }),
      ],
    ] as const)(
      '%s 移除的圖片記在它的異動紀錄，孤兒清理才找得到換下的圖',
      async (resource, resourceId, handler, param, update) => {
        await update(upload('a'));
        await db.delete(auditLog);

        await audited<unknown>(handler, 'PATCH', { [param]: resourceId }, () =>
          update([]),
        );

        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toContainEqual(
            expect.objectContaining({
              action: 'update',
              resource,
              resourceId,
              changes: expect.objectContaining({
                image: { before: photo('a'), after: null },
              }),
            }),
          ),
        );
        await db.delete(auditLog);
      },
    );
  });

  describe('drink facts', () => {
    const facts = (cupSize: '12oz' | '16oz') => ({
      cupSize,
      caffeineMaxMg: 0,
      sugarMaxG: 25,
      caloriesMaxKcal: 109,
    });
    const missingOf = async (id: string) =>
      (await service.items('drinks')).find((item) => item.id === id)
        ?.drinkFactsMissing;

    beforeEach(async () => {
      await db
        .insert(catalogModifierGroup)
        .values({ id: 'cup', displayName: name('杯型') });
      await db.insert(catalogModifier).values([
        {
          id: 'regular-cup',
          catalogModifierGroupId: 'cup',
          displayName: name('中杯'),
          cupSize: '12oz',
        },
        {
          id: 'large-cup',
          catalogModifierGroupId: 'cup',
          displayName: name('大杯'),
          cupSize: '16oz',
        },
      ]);
    });

    afterEach(async () => {
      await db.delete(catalogModifierGroup);
    });

    it('寫入最高值與產地，更新其他欄位時保留，產地維持填寫的順序', async () => {
      const ingredientOrigins = { tea: ['JP'], coffee: ['CO', 'BR'] };
      const created = await service.createItem('drinks', {
        name: name('拿鐵'),
        drinkFacts: [facts('12oz')],
        ingredientOrigins,
      });
      const renamed = await service.updateItem(created.id, {
        name: name('那堤'),
      });
      expect(renamed).toMatchObject({
        drinkFacts: [facts('12oz')],
        ingredientOrigins,
      });

      const cleared = await service.updateItem(created.id, {
        drinkFacts: [],
        ingredientOrigins: null,
      });
      expect(cleared).toMatchObject({
        drinkFacts: [],
        ingredientOrigins: null,
      });
    });

    it('客人能選的每個杯型都填滿才算填好，餐點不用填', async () => {
      const { id } = await service.createItem('drinks', {
        name: name('拿鐵'),
        servingTemperatures: ['Iced'],
        modifierGroupIds: ['cup'],
      });
      const meal = await service.createItem('drinks', { name: name('薯條') });
      expect(await missingOf(id)).toBe(true);
      expect(await missingOf(meal.id)).toBe(false);

      await service.updateItem(id, { drinkFacts: [facts('12oz')] });
      expect(await missingOf(id)).toBe(true);

      await service.updateItem(id, { excludedModifierIds: ['large-cup'] });
      expect(await missingOf(id)).toBe(false);

      await service.updateItem(id, {
        excludedModifierIds: [],
        drinkFacts: [facts('12oz'), { ...facts('16oz'), caffeineMaxMg: null }],
      });
      expect(await missingOf(id)).toBe(true);

      await service.updateItem(id, {
        drinkFacts: [facts('12oz'), facts('16oz')],
      });
      expect(await missingOf(id)).toBe(false);
    });
  });

  describe('spice levels', () => {
    beforeEach(async () => {
      await db.insert(catalogModifierGroup).values([
        { id: 'spice', displayName: name('辣度') },
        { id: 'sauce', displayName: name('醬料') },
      ]);
      await db.insert(catalogModifier).values([
        {
          id: 'not-spicy',
          catalogModifierGroupId: 'spice',
          displayName: name('不辣'),
          spiceLevel: 'NotSpicy',
        },
        {
          id: 'medium',
          catalogModifierGroupId: 'spice',
          displayName: name('中辣'),
          spiceLevel: 'MediumSpicy',
        },
        {
          id: 'tomato',
          catalogModifierGroupId: 'sauce',
          displayName: name('紅醬'),
        },
      ]);
    });

    afterEach(async () => {
      await db.delete(catalogModifierGroup);
    });

    it('推薦辣度要對得到連結群組裡沒被停用的辣度選項', async () => {
      const created = await service.createItem('drinks', {
        name: name('辣味義大利麵'),
        modifierGroupIds: ['spice', 'sauce'],
        recommendedSpiceLevel: 'MediumSpicy',
      });
      expect(created.recommendedSpiceLevel).toBe('MediumSpicy');

      expect(
        await errorCode(
          service.createItem('drinks', {
            name: name('辣味燉飯'),
            modifierGroupIds: ['spice'],
            recommendedSpiceLevel: 'ExtraSpicy',
          }),
        ),
      ).toBe('catalogItemRecommendedSpiceLevelUnavailable');
      expect(
        await errorCode(
          service.createItem('drinks', {
            name: name('辣味燉飯'),
            modifierGroupIds: ['spice'],
            excludedModifierIds: ['medium'],
            recommendedSpiceLevel: 'MediumSpicy',
          }),
        ),
      ).toBe('catalogItemRecommendedSpiceLevelUnavailable');
      expect(
        await errorCode(
          service.updateItem(created.id, { modifierGroupIds: ['sauce'] }),
        ),
      ).toBe('catalogItemRecommendedSpiceLevelUnavailable');
      expect((await service.item(created.id)).modifierGroupIds).toEqual([
        'spice',
        'sauce',
      ]);
    });

    it('固定辣度的品項不能連結有辣度選項的群組，停用全部辣度選項則可以', async () => {
      expect(
        await errorCode(
          service.createItem('drinks', {
            name: name('麻辣鍋'),
            modifierGroupIds: ['spice'],
            fixedSpiceLevel: 'ExtraSpicy',
          }),
        ),
      ).toBe('catalogItemFixedSpiceLevelAdjustable');

      const created = await service.createItem('drinks', {
        name: name('麻辣鍋'),
        modifierGroupIds: ['sauce'],
        fixedSpiceLevel: 'ExtraSpicy',
      });
      expect(created.fixedSpiceLevel).toBe('ExtraSpicy');

      const excluded = await service.updateItem(created.id, {
        modifierGroupIds: ['sauce', 'spice'],
        excludedModifierIds: ['not-spicy', 'medium'],
      });
      expect(excluded.modifierGroupIds).toEqual(['sauce', 'spice']);
    });

    it('推薦辣度與固定辣度不能同時有值', async () => {
      expect(
        await errorCode(
          service.createItem('drinks', {
            name: name('辣味義大利麵'),
            modifierGroupIds: ['spice'],
            recommendedSpiceLevel: 'MediumSpicy',
            fixedSpiceLevel: 'MediumSpicy',
          }),
        ),
      ).toBe('catalogItemSpiceLevelConflict');

      const created = await service.createItem('drinks', {
        name: name('辣味義大利麵'),
        modifierGroupIds: ['spice'],
        recommendedSpiceLevel: 'MediumSpicy',
      });
      expect(
        await errorCode(
          service.updateItem(created.id, { fixedSpiceLevel: 'MediumSpicy' }),
        ),
      ).toBe('catalogItemSpiceLevelConflict');
    });

    it('同一個群組裡辣度不能重複，不同群組可以', async () => {
      expect(
        await errorCode(
          service.createModifier('spice', {
            displayName: name('也是中辣'),
            spiceLevel: 'MediumSpicy',
          }),
        ),
      ).toBe('catalogModifierSpiceLevelTaken');
      expect(
        await errorCode(
          service.updateModifier('not-spicy', { spiceLevel: 'MediumSpicy' }),
        ),
      ).toBe('catalogModifierSpiceLevelTaken');

      const created = await service.createModifier('sauce', {
        displayName: name('辣紅醬'),
        spiceLevel: 'MediumSpicy',
      });
      expect(created.spiceLevel).toBe('MediumSpicy');
    });

    it('還有品項推薦這個辣度時，選項不能刪除或改掉辣度，其他欄位照常更新', async () => {
      const pasta = await service.createItem('drinks', {
        name: name('辣味義大利麵'),
        modifierGroupIds: ['spice', 'sauce'],
        recommendedSpiceLevel: 'MediumSpicy',
      });
      const blocked = {
        response: {
          code: 'catalogModifierSpiceLevelRecommended',
          catalogItems: [{ id: pasta.id, name: '辣味義大利麵' }],
        },
      };

      await expect(service.deleteModifier('medium')).rejects.toMatchObject(
        blocked,
      );
      for (const spiceLevel of [null, 'ExtraSpicy'] as const)
        await expect(
          service.updateModifier('medium', { spiceLevel }),
        ).rejects.toMatchObject(blocked);
      await service.updateModifier('medium', {
        displayName: name('中辣（微麻）'),
        spiceLevel: 'MediumSpicy',
      });
      await service.updateModifier('not-spicy', { spiceLevel: null });

      await service.updateModifier('tomato', { spiceLevel: 'MediumSpicy' });
      await service.updateModifier('medium', { spiceLevel: null });
      expect(
        await errorCode(service.updateModifier('tomato', { spiceLevel: null })),
      ).toBe('catalogModifierSpiceLevelRecommended');

      await service.updateItem(pasta.id, { recommendedSpiceLevel: null });
      await service.deleteModifier('tomato');
    });

    it('停用這個選項的品項不擋，另一個群組的同辣度選項被停用時不算可選', async () => {
      const pasta = await service.createItem('drinks', {
        name: name('辣味義大利麵'),
        modifierGroupIds: ['spice', 'sauce'],
        recommendedSpiceLevel: 'MediumSpicy',
      });
      await service.updateModifier('tomato', { spiceLevel: 'MediumSpicy' });
      await service.updateItem(pasta.id, { excludedModifierIds: ['tomato'] });

      expect(await errorCode(service.deleteModifier('medium'))).toBe(
        'catalogModifierSpiceLevelRecommended',
      );
      await service.deleteModifier('tomato');
    });

    it('群組連結到固定辣度的品項時，選項不能設定辣度', async () => {
      const fixed = await service.createItem('drinks', {
        name: name('麻辣鍋'),
        modifierGroupIds: ['sauce'],
        fixedSpiceLevel: 'ExtraSpicy',
      });

      expect(
        await errorCode(
          service.createModifier('sauce', {
            displayName: name('辣紅醬'),
            spiceLevel: 'MediumSpicy',
          }),
        ),
      ).toBe('catalogModifierGroupHasFixedSpiceItem');
      expect(
        await errorCode(
          service.updateModifier('tomato', { spiceLevel: 'MediumSpicy' }),
        ),
      ).toBe('catalogModifierGroupHasFixedSpiceItem');

      await service.updateItem(fixed.id, { excludedModifierIds: ['tomato'] });
      expect(
        (await service.updateModifier('tomato', { spiceLevel: 'MediumSpicy' }))
          .spiceLevel,
      ).toBe('MediumSpicy');
    });
  });

  describe('catalog items', () => {
    beforeEach(async () => {
      await db.insert(catalogItem).values([
        {
          id: 'latte',
          catalogSectionId: 'coffee',
          name: name('拿鐵'),
          sortOrder: 0,
        },
        {
          id: 'mocha',
          catalogSectionId: 'coffee',
          name: name('摩卡'),
          sweetness: 'Fixed',
          fixedSweetnessLevel: 'HalfSugar',
          sortOrder: 1,
        },
        {
          id: 'tea',
          catalogSectionId: 'drinks',
          name: name('紅茶'),
          sortOrder: 0,
        },
      ]);
    });

    const sortOrdersOf = async (catalogSectionId: string) =>
      (await service.items(catalogSectionId)).map(({ id, sortOrder }) => [
        id,
        sortOrder,
      ]);

    describe('createItem', () => {
      it('建立品牌品項，排在該分類最前面，不動其他分類', async () => {
        const created = await service.createItem('coffee', {
          name: name('美式'),
          suggestedPrice: '90.00',
        });

        expect(created).toMatchObject({
          ownerOrganizationId: null,
          catalogSectionId: 'coffee',
          suggestedPrice: '90.00',
          sweetness: 'NotApplicable',
          servingTemperatures: [],
          discontinued: false,
          sortOrder: 0,
        });
        expect(await sortOrdersOf('coffee')).toEqual([
          [created.id, 0],
          ['latte', 1],
          ['mocha', 2],
        ]);
        expect(await sortOrdersOf('drinks')).toEqual([['tea', 0]]);
      });

      it('推薦溫度不屬於可供應的冷熱時存 null，甜度不可調時不存推薦甜度', async () => {
        const created = await service.createItem('coffee', {
          name: name('美式'),
          servingTemperatures: ['Hot'],
          recommendedServingTemperatureLevel: 'LessIce',
          recommendedSweetnessLevel: 'NoSugar',
        });

        expect(created).toMatchObject({
          recommendedServingTemperatureLevel: null,
          recommendedSweetnessLevel: null,
        });
      });

      it('品牌品項不能放在獨家分類', async () => {
        expect(
          await errorCode(service.createItem('local', { name: name('美式') })),
        ).toBe('catalogItemSectionOwnerMismatch');
      });

      it('分類不存在時回找不到', async () => {
        expect(
          await errorCode(
            service.createItem('missing', { name: name('美式') }),
          ),
        ).toBe('catalogSectionNotFound');
      });

      it('甜度固定卻沒有固定甜度時拒絕', async () => {
        expect(
          await errorCode(
            service.createItem('coffee', {
              name: name('美式'),
              sweetness: 'Fixed',
            }),
          ),
        ).toBe('fixedSweetnessLevelRequired');
      });

      it('促銷結束日早於開始日時拒絕', async () => {
        expect(
          await errorCode(
            service.createItem('coffee', {
              name: name('美式'),
              priceSpecification: {
                price: '80.00',
                validFrom: '2026-12-31',
                validThrough: '2026-12-01',
              },
            }),
          ),
        ).toBe('promoDateRangeInvalid');
      });

      it('促銷價高於建議售價時拒絕，修改時也一樣', async () => {
        const pricing = {
          priceSpecification: { price: '120.00' },
          suggestedPrice: '90.00',
        };
        expect(
          await errorCode(
            service.createItem('coffee', { name: name('美式'), ...pricing }),
          ),
        ).toBe('promoPriceAbovePrice');

        const { id } = await service.createItem('coffee', {
          name: name('美式'),
          suggestedPrice: pricing.suggestedPrice,
        });
        expect(
          await errorCode(
            service.updateItem(id, {
              priceSpecification: pricing.priceSpecification,
            }),
          ),
        ).toBe('promoPriceAbovePrice');
        await service.deleteItem(id);
      });
    });

    describe('items', () => {
      it('依排序列出分類的品項，原樣回傳漏網的 data URL', async () => {
        await db
          .update(catalogItem)
          .set({ image: 'data:image/png;base64,AAAA' })
          .where(eq(catalogItem.id, 'latte'));

        const items = await service.items('coffee');

        expect(items.map(({ id }) => id)).toEqual(['latte', 'mocha']);
        expect(items[0].image).toBe('data:image/png;base64,AAAA');
      });

      it('分類不存在時回找不到', async () => {
        expect(await errorCode(service.items('missing'))).toBe(
          'catalogSectionNotFound',
        );
      });
    });

    it('allItems 一次列出所有分類的品項，分類內的順序與 items 相同', async () => {
      await db
        .update(catalogItem)
        .set({ sortOrder: 2 })
        .where(eq(catalogItem.id, 'latte'));
      const sections = await db.query.catalogSection.findMany({
        columns: { id: true },
      });

      const items = await service.allItems();

      expect(
        items
          .filter(({ catalogSectionId }) => catalogSectionId === 'coffee')
          .map(({ id }) => id),
      ).toEqual(['mocha', 'latte']);
      for (const { id } of sections)
        expect(
          items.filter(({ catalogSectionId }) => catalogSectionId === id),
        ).toEqual(await service.items(id));
      expect(new Set(items.map((item) => item.catalogSectionId)).size).toBe(2);
    });

    describe('updateItem', () => {
      it('甜度改為可調時清掉固定甜度', async () => {
        expect(
          await service.updateItem('mocha', {
            sweetness: 'Adjustable',
            recommendedSweetnessLevel: 'LessSugar',
          }),
        ).toMatchObject({
          sweetness: 'Adjustable',
          fixedSweetnessLevel: null,
          recommendedSweetnessLevel: 'LessSugar',
        });
      });

      it('只改其他欄位時保留現有甜度設定', async () => {
        expect(
          await service.updateItem('mocha', {
            discontinued: true,
            suggestedPrice: null,
          }),
        ).toMatchObject({
          discontinued: true,
          suggestedPrice: null,
          sweetness: 'Fixed',
          fixedSweetnessLevel: 'HalfSugar',
        });
      });

      it('品項不存在時回找不到', async () => {
        expect(
          await errorCode(service.updateItem('missing', { name: name('x') })),
        ).toBe('catalogItemNotFound');
      });

      it('換分類時排在新分類最前面，其他欄位與原分類不變', async () => {
        expect(
          await service.updateItem('mocha', { catalogSectionId: 'drinks' }),
        ).toMatchObject({
          catalogSectionId: 'drinks',
          fixedSweetnessLevel: 'HalfSugar',
          sortOrder: 0,
        });
        expect(await sortOrdersOf('drinks')).toEqual([
          ['mocha', 0],
          ['tea', 1],
        ]);
        expect(await sortOrdersOf('coffee')).toEqual([['latte', 0]]);
      });

      it('送出原本的分類時不改排序', async () => {
        await service.updateItem('mocha', { catalogSectionId: 'coffee' });

        expect(await sortOrdersOf('coffee')).toEqual([
          ['latte', 0],
          ['mocha', 1],
        ]);
      });

      it('品牌品項不能移到獨家分類，分類不存在時回找不到', async () => {
        expect(
          await errorCode(
            service.updateItem('latte', { catalogSectionId: 'local' }),
          ),
        ).toBe('catalogItemSectionOwnerMismatch');
        expect(
          await errorCode(
            service.updateItem('latte', { catalogSectionId: 'missing' }),
          ),
        ).toBe('catalogSectionNotFound');
      });

      it('獨家品項可移到品牌分類或本店獨家分類，不能移到別店的', async () => {
        const { id } = await service.createItem(
          'local',
          { name: name('限定') },
          ORG,
        );

        expect(
          await service.updateItem(id, { catalogSectionId: 'coffee' }, ORG),
        ).toMatchObject({ catalogSectionId: 'coffee' });
        expect(
          await service.updateItem(id, { catalogSectionId: 'local' }),
        ).toMatchObject({ catalogSectionId: 'local' });
        expect(
          await errorCode(
            service.updateItem(id, { catalogSectionId: 'other-local' }, ORG),
          ),
        ).toBe('catalogItemSectionOwnerMismatch');
      });
    });

    it('reorderItems 只重排該分類的品項', async () => {
      await service.reorderItems('coffee', ['mocha', 'latte', 'tea']);

      expect(await sortOrdersOf('coffee')).toEqual([
        ['mocha', 0],
        ['latte', 1],
      ]);
      expect(await sortOrdersOf('drinks')).toEqual([['tea', 0]]);
    });

    it('item 品項不存在時回找不到', async () => {
      expect(await errorCode(service.item('missing'))).toBe(
        'catalogItemNotFound',
      );
    });

    describe('excludedModifierIds', () => {
      beforeEach(async () => {
        await db
          .insert(catalogModifierGroup)
          .values({ id: 'foam', displayName: name('奶蓋') });
        await db.insert(catalogModifier).values([
          {
            id: 'matcha',
            catalogModifierGroupId: 'foam',
            displayName: name('抹茶'),
          },
          {
            id: 'hojicha',
            catalogModifierGroupId: 'foam',
            displayName: name('焙茶'),
          },
        ]);
      });

      afterEach(async () => {
        await db
          .delete(catalogModifierGroup)
          .where(
            inArray(catalogModifierGroup.id, [
              'foam',
              'local-foam',
              'other-foam',
            ]),
          );
      });

      const excludedRows = () =>
        db
          .select({
            catalogItemId: catalogItemExcludedModifier.catalogItemId,
            catalogModifierId: catalogItemExcludedModifier.catalogModifierId,
          })
          .from(catalogItemExcludedModifier)
          .orderBy(
            asc(catalogItemExcludedModifier.catalogItemId),
            asc(catalogItemExcludedModifier.catalogModifierId),
          );

      it('建立品項時一併寫入停用的選項，讀取與列表都回傳', async () => {
        const created = await service.createItem('coffee', {
          name: name('麥芽可可拿鐵'),
          excludedModifierIds: ['matcha', 'hojicha'],
        });

        expect(created.excludedModifierIds).toEqual(['hojicha', 'matcha']);
        expect((await service.item(created.id)).excludedModifierIds).toEqual([
          'hojicha',
          'matcha',
        ]);
        expect(
          (await service.items('coffee')).map(({ id, excludedModifierIds }) => [
            id,
            excludedModifierIds,
          ]),
        ).toEqual([
          [created.id, ['hojicha', 'matcha']],
          ['latte', []],
          ['mocha', []],
        ]);
      });

      it('更新時整組取代，沒帶就保留，空陣列清空，不動其他品項', async () => {
        await db.insert(catalogItemExcludedModifier).values([
          {
            id: 'latte-matcha',
            catalogItemId: 'latte',
            catalogModifierId: 'matcha',
          },
          {
            id: 'mocha-matcha',
            catalogItemId: 'mocha',
            catalogModifierId: 'matcha',
          },
        ]);

        expect(
          await service.updateItem('latte', {
            excludedModifierIds: ['hojicha', 'matcha'],
          }),
        ).toMatchObject({ excludedModifierIds: ['hojicha', 'matcha'] });
        expect(
          await db
            .select({ id: catalogItemExcludedModifier.id })
            .from(catalogItemExcludedModifier)
            .where(eq(catalogItemExcludedModifier.id, 'latte-matcha')),
        ).toHaveLength(1);
        expect(
          await service.updateItem('latte', { discontinued: true }),
        ).toMatchObject({ excludedModifierIds: ['hojicha', 'matcha'] });
        expect(
          await service.updateItem('latte', { excludedModifierIds: [] }),
        ).toMatchObject({ excludedModifierIds: [] });
        expect(await excludedRows()).toEqual([
          { catalogItemId: 'mocha', catalogModifierId: 'matcha' },
        ]);
      });

      it('PATCH 只帶停用選項時，以品項為對象寫入異動紀錄', async () => {
        await db.delete(auditLog);
        const body = { excludedModifierIds: ['matcha'] };
        const request = {
          body,
          method: 'PATCH',
          params: { catalogItemId: 'latte' },
          user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
        };
        const handler: unknown = Reflect.get(
          AdminCatalogController.prototype,
          'updateItem',
        );
        const context = {
          getClass: () => AdminCatalogController,
          getHandler: () => handler,
          getType: () => 'http',
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;
        const next: CallHandler = {
          handle: () => from(service.updateItem('latte', body)),
        };

        await lastValueFrom(
          new AuditInterceptor(
            new Reflector(),
            db as unknown as DrizzleDB,
          ).intercept(context, next),
        );

        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toEqual([
            expect.objectContaining({
              action: 'update',
              resource: 'catalogItem',
              resourceId: 'latte',
              resourceLabel: name('拿鐵'),
              changes: expect.objectContaining({
                catalogModifierId: { before: null, after: 'matcha' },
              }),
            }),
          ]),
        );
      });

      it('選項不存在時回找不到，不寫入任何變更', async () => {
        expect(
          await errorCode(
            service.updateItem('latte', {
              discontinued: true,
              excludedModifierIds: ['matcha', 'missing'],
            }),
          ),
        ).toBe('catalogModifierNotFound');
        expect(await excludedRows()).toEqual([]);
        expect((await service.item('latte')).discontinued).toBe(false);
        expect(
          await errorCode(
            service.createItem('coffee', {
              name: name('美式'),
              excludedModifierIds: ['missing'],
            }),
          ),
        ).toBe('catalogModifierNotFound');
      });

      it('品牌品項只能停用品牌選項，獨家品項可再停用同門市獨家群組的選項', async () => {
        await db.insert(catalogModifierGroup).values([
          {
            id: 'local-foam',
            ownerOrganizationId: ORG,
            displayName: name('本店奶蓋'),
          },
          {
            id: 'other-foam',
            ownerOrganizationId: OTHER_ORG,
            displayName: name('他店奶蓋'),
          },
        ]);
        await db.insert(catalogModifier).values([
          {
            id: 'local-cheese',
            catalogModifierGroupId: 'local-foam',
            displayName: name('起司'),
          },
          {
            id: 'other-cheese',
            catalogModifierGroupId: 'other-foam',
            displayName: name('起司'),
          },
        ]);

        expect(
          await errorCode(
            service.updateItem('latte', {
              excludedModifierIds: ['matcha', 'local-cheese'],
            }),
          ),
        ).toBe('catalogItemExcludedModifierOwnerMismatch');
        await db
          .update(catalogItem)
          .set({ ownerOrganizationId: ORG })
          .where(eq(catalogItem.id, 'latte'));
        expect(
          await errorCode(
            service.updateItem('latte', {
              excludedModifierIds: ['other-cheese'],
            }),
          ),
        ).toBe('catalogItemExcludedModifierOwnerMismatch');
        expect(await excludedRows()).toEqual([]);
        expect(
          await service.updateItem('latte', {
            excludedModifierIds: ['local-cheese', 'matcha'],
          }),
        ).toMatchObject({ excludedModifierIds: ['local-cheese', 'matcha'] });
      });

      it('刪除品項或選項時連帶刪除停用設定，刪除品項時回傳原本的設定', async () => {
        await db.insert(catalogItemExcludedModifier).values([
          {
            id: 'latte-matcha',
            catalogItemId: 'latte',
            catalogModifierId: 'matcha',
          },
          {
            id: 'mocha-hojicha',
            catalogItemId: 'mocha',
            catalogModifierId: 'hojicha',
          },
        ]);

        expect((await service.deleteItem('latte')).excludedModifierIds).toEqual(
          ['matcha'],
        );
        await service.deleteModifier('hojicha');
        expect(await excludedRows()).toEqual([]);
      });
    });

    describe('modifierGroupIds', () => {
      beforeEach(async () => {
        await db.insert(catalogModifierGroup).values([
          { id: 'milk', displayName: name('奶類') },
          { id: 'syrup', displayName: name('糖漿') },
          {
            id: 'local-topping',
            ownerOrganizationId: ORG,
            displayName: name('本店配料'),
          },
          {
            id: 'other-topping',
            ownerOrganizationId: OTHER_ORG,
            displayName: name('他店配料'),
          },
        ]);
      });

      afterEach(async () => {
        await db.delete(catalogModifierGroup);
      });

      const linkRows = () =>
        db
          .select({
            id: catalogItemModifierGroup.id,
            catalogItemId: catalogItemModifierGroup.catalogItemId,
            catalogModifierGroupId:
              catalogItemModifierGroup.catalogModifierGroupId,
            sortOrder: catalogItemModifierGroup.sortOrder,
          })
          .from(catalogItemModifierGroup)
          .orderBy(
            asc(catalogItemModifierGroup.catalogItemId),
            asc(catalogItemModifierGroup.sortOrder),
          );

      it('建立品項時依傳入順序連結群組，讀取與列表都依順序回傳', async () => {
        const created = await service.createItem('coffee', {
          name: name('麥芽可可拿鐵'),
          modifierGroupIds: ['syrup', 'milk'],
        });

        expect(created.modifierGroupIds).toEqual(['syrup', 'milk']);
        expect((await service.item(created.id)).modifierGroupIds).toEqual([
          'syrup',
          'milk',
        ]);
        expect(
          (await service.items('coffee')).map(({ id, modifierGroupIds }) => [
            id,
            modifierGroupIds,
          ]),
        ).toEqual([
          [created.id, ['syrup', 'milk']],
          ['latte', []],
          ['mocha', []],
        ]);
      });

      it('更新時整組取代並依新順序排列，沿用既有連結列，沒帶就保留，空陣列清空，不動其他品項', async () => {
        await db.insert(catalogItemModifierGroup).values([
          {
            id: 'latte-milk',
            catalogItemId: 'latte',
            catalogModifierGroupId: 'milk',
            sortOrder: 0,
          },
          {
            id: 'mocha-milk',
            catalogItemId: 'mocha',
            catalogModifierGroupId: 'milk',
            sortOrder: 0,
          },
        ]);

        expect(
          await service.updateItem('latte', {
            modifierGroupIds: ['syrup', 'milk'],
          }),
        ).toMatchObject({ modifierGroupIds: ['syrup', 'milk'] });
        expect(await linkRows()).toEqual([
          {
            id: expect.any(String),
            catalogItemId: 'latte',
            catalogModifierGroupId: 'syrup',
            sortOrder: 0,
          },
          {
            id: 'latte-milk',
            catalogItemId: 'latte',
            catalogModifierGroupId: 'milk',
            sortOrder: 1,
          },
          {
            id: 'mocha-milk',
            catalogItemId: 'mocha',
            catalogModifierGroupId: 'milk',
            sortOrder: 0,
          },
        ]);
        expect(
          await service.updateItem('latte', { discontinued: true }),
        ).toMatchObject({ modifierGroupIds: ['syrup', 'milk'] });
        expect(
          await service.updateItem('latte', { modifierGroupIds: ['milk'] }),
        ).toMatchObject({ modifierGroupIds: ['milk'] });
        expect(
          await service.updateItem('latte', { modifierGroupIds: [] }),
        ).toMatchObject({ modifierGroupIds: [] });
        expect(await linkRows()).toEqual([
          {
            id: 'mocha-milk',
            catalogItemId: 'mocha',
            catalogModifierGroupId: 'milk',
            sortOrder: 0,
          },
        ]);
      });

      it('群組不存在時回找不到，不寫入任何變更', async () => {
        expect(
          await errorCode(
            service.updateItem('latte', {
              discontinued: true,
              modifierGroupIds: ['milk', 'missing'],
            }),
          ),
        ).toBe('catalogModifierGroupNotFound');
        expect(await linkRows()).toEqual([]);
        expect((await service.item('latte')).discontinued).toBe(false);
        expect(
          await errorCode(
            service.createItem('coffee', {
              name: name('美式'),
              modifierGroupIds: ['missing'],
            }),
          ),
        ).toBe('catalogModifierGroupNotFound');
        expect(await sortOrdersOf('coffee')).toEqual([
          ['latte', 0],
          ['mocha', 1],
        ]);
      });

      it('品牌品項只能連品牌群組，獨家品項可再連同門市的獨家群組', async () => {
        expect(
          await errorCode(
            service.updateItem('latte', {
              modifierGroupIds: ['milk', 'local-topping'],
            }),
          ),
        ).toBe('catalogItemModifierGroupOwnerMismatch');
        await db
          .update(catalogItem)
          .set({ ownerOrganizationId: ORG })
          .where(eq(catalogItem.id, 'latte'));
        expect(
          await errorCode(
            service.updateItem('latte', {
              modifierGroupIds: ['other-topping'],
            }),
          ),
        ).toBe('catalogItemModifierGroupOwnerMismatch');
        expect(await linkRows()).toEqual([]);
        expect(
          await service.updateItem('latte', {
            modifierGroupIds: ['local-topping', 'milk'],
          }),
        ).toMatchObject({ modifierGroupIds: ['local-topping', 'milk'] });
      });

      it('PATCH 只帶群組連結時，以品項為對象寫入異動紀錄', async () => {
        await db.delete(auditLog);
        const body = { modifierGroupIds: ['milk'] };
        const request = {
          body,
          method: 'PATCH',
          params: { catalogItemId: 'latte' },
          user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
        };
        const handler: unknown = Reflect.get(
          AdminCatalogController.prototype,
          'updateItem',
        );
        const context = {
          getClass: () => AdminCatalogController,
          getHandler: () => handler,
          getType: () => 'http',
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;
        const next: CallHandler = {
          handle: () => from(service.updateItem('latte', body)),
        };

        await lastValueFrom(
          new AuditInterceptor(
            new Reflector(),
            db as unknown as DrizzleDB,
          ).intercept(context, next),
        );

        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toEqual([
            expect.objectContaining({
              action: 'update',
              resource: 'catalogItem',
              resourceId: 'latte',
              resourceLabel: name('拿鐵'),
              changes: expect.objectContaining({
                catalogModifierGroupId: { before: null, after: 'milk' },
              }),
            }),
          ]),
        );
      });

      it('刪除品項時連帶刪除連結並回傳原本的群組', async () => {
        await db.insert(catalogItemModifierGroup).values([
          {
            id: 'latte-syrup',
            catalogItemId: 'latte',
            catalogModifierGroupId: 'syrup',
            sortOrder: 0,
          },
          {
            id: 'latte-milk',
            catalogItemId: 'latte',
            catalogModifierGroupId: 'milk',
            sortOrder: 1,
          },
        ]);

        expect((await service.deleteItem('latte')).modifierGroupIds).toEqual([
          'syrup',
          'milk',
        ]);
        expect(await linkRows()).toEqual([]);
      });
    });

    describe('addOns', () => {
      beforeEach(async () => {
        await db.insert(catalogItem).values([
          {
            id: 'local-cake',
            ownerOrganizationId: ORG,
            catalogSectionId: 'local',
            name: name('本店蛋糕'),
          },
          {
            id: 'other-cake',
            ownerOrganizationId: OTHER_ORG,
            catalogSectionId: 'other-local',
            name: name('他店蛋糕'),
          },
        ]);
      });

      const addOnRows = () =>
        db
          .select({
            id: catalogItemAddOn.id,
            catalogItemId: catalogItemAddOn.catalogItemId,
            addOnCatalogItemId: catalogItemAddOn.addOnCatalogItemId,
            addOnCatalogSectionId: catalogItemAddOn.addOnCatalogSectionId,
            sortOrder: catalogItemAddOn.sortOrder,
          })
          .from(catalogItemAddOn)
          .orderBy(
            asc(catalogItemAddOn.catalogItemId),
            asc(catalogItemAddOn.sortOrder),
          );

      const toItem = (id: string, price: string | null = null) => ({
        catalogItemId: id,
        catalogSectionId: null,
        price,
      });
      const toSection = (id: string, price: string | null = null) => ({
        catalogItemId: null,
        catalogSectionId: id,
        price,
      });

      it('建立品項時依傳入順序寫入加購品項與分類，讀取與列表都依順序回傳', async () => {
        const created = await service.createItem('coffee', {
          name: name('麥芽可可拿鐵'),
          addOns: [{ catalogSectionId: 'drinks' }, { catalogItemId: 'latte' }],
        });

        const expected = [toSection('drinks'), toItem('latte')];
        expect(created.addOns).toEqual(expected);
        expect((await service.item(created.id)).addOns).toEqual(expected);
        expect(
          (await service.items('coffee')).map(({ id, addOns }) => [id, addOns]),
        ).toEqual([
          [created.id, expected],
          ['latte', []],
          ['mocha', []],
        ]);
      });

      it('更新時整組取代並依新順序排列，沿用既有加購列，沒帶就保留，空陣列清空，不動其他品項', async () => {
        await db.insert(catalogItemAddOn).values([
          {
            id: 'latte-mocha',
            catalogItemId: 'latte',
            addOnCatalogItemId: 'mocha',
            sortOrder: 0,
          },
          {
            id: 'latte-drinks',
            catalogItemId: 'latte',
            addOnCatalogSectionId: 'drinks',
            sortOrder: 1,
          },
          {
            id: 'mocha-latte',
            catalogItemId: 'mocha',
            addOnCatalogItemId: 'latte',
            sortOrder: 0,
          },
        ]);
        const mochaLatte = {
          id: 'mocha-latte',
          catalogItemId: 'mocha',
          addOnCatalogItemId: 'latte',
          addOnCatalogSectionId: null,
          sortOrder: 0,
        };

        expect(
          await service.updateItem('latte', {
            addOns: [
              { catalogSectionId: 'drinks' },
              { catalogItemId: 'tea' },
              { catalogItemId: 'mocha' },
            ],
          }),
        ).toMatchObject({
          addOns: [toSection('drinks'), toItem('tea'), toItem('mocha')],
        });
        expect(await addOnRows()).toEqual([
          {
            id: 'latte-drinks',
            catalogItemId: 'latte',
            addOnCatalogItemId: null,
            addOnCatalogSectionId: 'drinks',
            sortOrder: 0,
          },
          {
            id: expect.any(String),
            catalogItemId: 'latte',
            addOnCatalogItemId: 'tea',
            addOnCatalogSectionId: null,
            sortOrder: 1,
          },
          {
            id: 'latte-mocha',
            catalogItemId: 'latte',
            addOnCatalogItemId: 'mocha',
            addOnCatalogSectionId: null,
            sortOrder: 2,
          },
          mochaLatte,
        ]);
        expect(
          await service.updateItem('latte', { discontinued: true }),
        ).toMatchObject({
          addOns: [toSection('drinks'), toItem('tea'), toItem('mocha')],
        });
        expect(
          await service.updateItem('latte', {
            addOns: [{ catalogItemId: 'tea' }],
          }),
        ).toMatchObject({ addOns: [toItem('tea')] });
        expect(await service.updateItem('latte', { addOns: [] })).toMatchObject(
          { addOns: [] },
        );
        expect(await addOnRows()).toEqual([mochaLatte]);
      });

      it('加購價沒帶就保留，null 才清除，換順序與改價都沿用既有加購列', async () => {
        await service.updateItem('latte', {
          addOns: [
            { catalogItemId: 'mocha', price: '30' },
            { catalogSectionId: 'drinks', price: '15.5' },
          ],
        });
        const ids = (await addOnRows()).map(({ id }) => id);
        const expected = [
          toItem('mocha', '30.00'),
          toSection('drinks', '15.50'),
        ];
        expect((await service.item('latte')).addOns).toEqual(expected);
        expect(
          (await service.items('coffee')).find(({ id }) => id === 'latte')
            ?.addOns,
        ).toEqual(expected);

        expect(
          (
            await service.updateItem('latte', {
              addOns: [
                { catalogSectionId: 'drinks' },
                { catalogItemId: 'mocha' },
                { catalogItemId: 'tea' },
              ],
            })
          ).addOns,
        ).toEqual([
          toSection('drinks', '15.50'),
          toItem('mocha', '30.00'),
          toItem('tea'),
        ]);

        expect(
          (
            await service.updateItem('latte', {
              addOns: [
                { catalogSectionId: 'drinks', price: null },
                { catalogItemId: 'mocha', price: '25' },
              ],
            })
          ).addOns,
        ).toEqual([toSection('drinks'), toItem('mocha', '25.00')]);
        expect((await addOnRows()).map(({ id }) => id)).toEqual(
          ids.toReversed(),
        );
      });

      it('套餐不能當直接指定的加購，分類則不擋', async () => {
        await service.createComboGroup('mocha', {
          displayName: name('飲品'),
          choices: [{ catalogItemId: 'tea' }],
        });

        expect(
          await errorCode(
            service.updateItem('latte', {
              addOns: [{ catalogItemId: 'mocha' }],
            }),
          ),
        ).toBe('catalogItemAddOnTargetIsCombo');
        expect(await addOnRows()).toEqual([]);
        expect(
          (
            await service.updateItem('latte', {
              addOns: [{ catalogSectionId: 'coffee' }],
            })
          ).addOns,
        ).toEqual([toSection('coffee')]);
      });

      it('更新時刪除兩欄都是空的舊加購列', async () => {
        await db.insert(catalogItemAddOn).values([
          { id: 'latte-legacy', catalogItemId: 'latte', sortOrder: 0 },
          { id: 'mocha-legacy', catalogItemId: 'mocha', sortOrder: 0 },
        ]);

        expect(
          await service.updateItem('latte', {
            addOns: [{ catalogItemId: 'mocha' }],
          }),
        ).toMatchObject({ addOns: [toItem('mocha')] });
        expect(await addOnRows()).toEqual([
          {
            id: expect.any(String),
            catalogItemId: 'latte',
            addOnCatalogItemId: 'mocha',
            addOnCatalogSectionId: null,
            sortOrder: 0,
          },
          {
            id: 'mocha-legacy',
            catalogItemId: 'mocha',
            addOnCatalogItemId: null,
            addOnCatalogSectionId: null,
            sortOrder: 0,
          },
        ]);
      });

      it('更新時刪除同時指定品項與分類的舊加購列，不留下另一個目標', async () => {
        await db.insert(catalogItemAddOn).values({
          id: 'latte-both',
          catalogItemId: 'latte',
          addOnCatalogItemId: 'mocha',
          addOnCatalogSectionId: 'drinks',
          sortOrder: 0,
        });

        expect(
          await service.updateItem('latte', {
            addOns: [{ catalogItemId: 'mocha' }],
          }),
        ).toMatchObject({ addOns: [toItem('mocha')] });
        expect(await addOnRows()).toEqual([
          {
            id: expect.not.stringMatching(/^latte-both$/),
            catalogItemId: 'latte',
            addOnCatalogItemId: 'mocha',
            addOnCatalogSectionId: null,
            sortOrder: 0,
          },
        ]);
      });

      it('每筆加購沒有或同時指定品項與分類、或加購自己時拒絕，不寫入任何變更', async () => {
        for (const addOns of [
          [{}],
          [{ catalogItemId: 'mocha', catalogSectionId: 'drinks' }],
        ])
          expect(
            await errorCode(
              service.updateItem('latte', { discontinued: true, addOns }),
            ),
          ).toBe('catalogItemAddOnTargetRequired');
        expect(
          await errorCode(
            service.updateItem('latte', {
              discontinued: true,
              addOns: [{ catalogItemId: 'mocha' }, { catalogItemId: 'latte' }],
            }),
          ),
        ).toBe('catalogItemAddOnSelf');
        expect(await addOnRows()).toEqual([]);
        expect((await service.item('latte')).discontinued).toBe(false);
      });

      it('加購的品項或分類不存在時回找不到，不寫入任何變更', async () => {
        for (const addOns of [
          [{ catalogItemId: 'mocha' }, { catalogItemId: 'missing' }],
          [{ catalogItemId: 'mocha' }, { catalogSectionId: 'missing' }],
        ])
          expect(
            await errorCode(
              service.updateItem('latte', { discontinued: true, addOns }),
            ),
          ).toBe('catalogItemAddOnTargetNotFound');
        expect(await addOnRows()).toEqual([]);
        expect((await service.item('latte')).discontinued).toBe(false);
        expect(
          await errorCode(
            service.createItem('coffee', {
              name: name('美式'),
              addOns: [{ catalogSectionId: 'missing' }],
            }),
          ),
        ).toBe('catalogItemAddOnTargetNotFound');
        expect(await sortOrdersOf('coffee')).toEqual([
          ['latte', 0],
          ['mocha', 1],
        ]);
      });

      it('品牌品項只能加購品牌品項與分類，獨家品項可再加購同門市的獨家品項與分類', async () => {
        for (const addOns of [
          [{ catalogItemId: 'mocha' }, { catalogItemId: 'local-cake' }],
          [{ catalogSectionId: 'local' }],
        ])
          expect(await errorCode(service.updateItem('latte', { addOns }))).toBe(
            'catalogItemAddOnOwnerMismatch',
          );
        await db
          .update(catalogItem)
          .set({ ownerOrganizationId: ORG })
          .where(eq(catalogItem.id, 'latte'));
        for (const addOns of [
          [{ catalogItemId: 'other-cake' }],
          [{ catalogSectionId: 'other-local' }],
        ])
          expect(await errorCode(service.updateItem('latte', { addOns }))).toBe(
            'catalogItemAddOnOwnerMismatch',
          );
        expect(await addOnRows()).toEqual([]);
        expect(
          await service.updateItem('latte', {
            addOns: [
              { catalogItemId: 'local-cake' },
              { catalogSectionId: 'local' },
              { catalogItemId: 'mocha' },
              { catalogSectionId: 'drinks' },
            ],
          }),
        ).toMatchObject({
          addOns: [
            toItem('local-cake'),
            toSection('local'),
            toItem('mocha'),
            toSection('drinks'),
          ],
        });
      });

      it('PATCH 只改加購價時，以品項為對象寫入異動紀錄', async () => {
        await db.delete(auditLog);
        await service.updateItem('latte', {
          addOns: [{ catalogItemId: 'mocha' }],
        });
        const body = { addOns: [{ catalogItemId: 'mocha', price: '30' }] };

        await audited('updateItem', 'PATCH', { catalogItemId: 'latte' }, () =>
          service.updateItem('latte', body),
        );

        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toEqual([
            expect.objectContaining({
              action: 'update',
              resource: 'catalogItem',
              resourceId: 'latte',
              changes: expect.objectContaining({
                price: { before: null, after: '30.00' },
              }),
            }),
          ]),
        );
      });

      it('PATCH 只帶加購時，以品項為對象寫入異動紀錄', async () => {
        await db.delete(auditLog);
        const body = { addOns: [{ catalogItemId: 'mocha' }] };
        const request = {
          body,
          method: 'PATCH',
          params: { catalogItemId: 'latte' },
          user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
        };
        const handler: unknown = Reflect.get(
          AdminCatalogController.prototype,
          'updateItem',
        );
        const context = {
          getClass: () => AdminCatalogController,
          getHandler: () => handler,
          getType: () => 'http',
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;
        const next: CallHandler = {
          handle: () => from(service.updateItem('latte', body)),
        };

        await lastValueFrom(
          new AuditInterceptor(
            new Reflector(),
            db as unknown as DrizzleDB,
          ).intercept(context, next),
        );

        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toEqual([
            expect.objectContaining({
              action: 'update',
              resource: 'catalogItem',
              resourceId: 'latte',
              resourceLabel: name('拿鐵'),
              changes: expect.objectContaining({
                addOnCatalogItemId: { before: null, after: 'mocha' },
              }),
            }),
          ]),
        );
      });

      it('刪除品項時連帶刪除加購並回傳原本的加購', async () => {
        await db.insert(catalogItemAddOn).values([
          {
            id: 'latte-drinks',
            catalogItemId: 'latte',
            addOnCatalogSectionId: 'drinks',
            sortOrder: 0,
          },
          {
            id: 'latte-mocha',
            catalogItemId: 'latte',
            addOnCatalogItemId: 'mocha',
            sortOrder: 1,
          },
        ]);

        expect((await service.deleteItem('latte')).addOns).toEqual([
          toSection('drinks'),
          toItem('mocha'),
        ]);
        expect(await addOnRows()).toEqual([]);
      });

      it('刪除分類時連帶刪除以它為目標的加購', async () => {
        await db
          .insert(catalogSection)
          .values({ id: 'seasonal', name: name('季節限定') });
        await service.updateItem('latte', {
          addOns: [
            { catalogSectionId: 'seasonal' },
            { catalogItemId: 'mocha' },
          ],
        });

        await service.deleteSection('seasonal');

        expect((await service.item('latte')).addOns).toEqual([toItem('mocha')]);
      });
    });

    describe('combo groups', () => {
      beforeEach(async () => {
        await db.insert(catalogItem).values([
          { id: 'set', catalogSectionId: 'drinks', name: name('早餐套餐') },
          {
            id: 'local-set',
            ownerOrganizationId: ORG,
            catalogSectionId: 'local',
            name: name('本店套餐'),
          },
          {
            id: 'local-cake',
            ownerOrganizationId: ORG,
            catalogSectionId: 'local',
            name: name('本店蛋糕'),
          },
          {
            id: 'other-cake',
            ownerOrganizationId: OTHER_ORG,
            catalogSectionId: 'other-local',
            name: name('他店蛋糕'),
          },
        ]);
      });

      const displayName = name('飲品');
      const createGroup = (
        choices: Parameters<typeof service.createComboGroup>[1]['choices'],
        catalogItemId = 'set',
      ) => service.createComboGroup(catalogItemId, { displayName, choices });

      it('列出把品項列為選項的套餐，同一套餐只列一次，以分類提供的不算', async () => {
        await createGroup([{ catalogItemId: 'tea' }]);
        await createGroup([{ catalogItemId: 'tea' }]);
        await createGroup([{ catalogItemId: 'latte' }], 'local-set');

        expect(await service.combosOffering('tea')).toEqual([
          { id: 'set', name: name('早餐套餐') },
        ]);
        await createGroup([{ catalogSectionId: 'coffee' }]);
        expect(await service.combosOffering('latte')).toEqual([
          { id: 'local-set', name: name('本店套餐') },
        ]);
        await expect(service.combosOffering('missing')).rejects.toMatchObject({
          response: { code: 'catalogItemNotFound' },
        });
      });

      it('建立時套用預設數量，依序寫入選項，新群組排最前面，列表依排序回傳', async () => {
        const drinks = await createGroup([
          { catalogSectionId: 'coffee' },
          { catalogItemId: 'tea', priceAdjustment: '10' },
        ]);
        expect(drinks).toMatchObject({
          catalogItemId: 'set',
          displayName,
          minSelectionCount: 1,
          maxSelectionCount: 1,
          includedPrice: null,
          sortOrder: 0,
          choices: [
            {
              catalogItemId: null,
              catalogSectionId: 'coffee',
              priceAdjustment: null,
            },
            {
              catalogItemId: 'tea',
              catalogSectionId: null,
              priceAdjustment: '10.00',
            },
          ],
        });

        const mains = await service.createComboGroup('set', {
          displayName: name('主餐'),
          minSelectionCount: 0,
          maxSelectionCount: 2,
          includedPrice: '90',
          choices: [{ catalogItemId: 'latte' }],
        });
        expect(await service.comboGroups('set')).toEqual([
          mains,
          { ...drinks, sortOrder: 1, updatedAt: expect.any(Date) },
        ]);
        expect(mains.includedPrice).toBe('90.00');

        await service.reorderComboGroups('set', [drinks.id, mains.id]);
        expect((await service.comboGroups('set')).map(({ id }) => id)).toEqual([
          drinks.id,
          mains.id,
        ]);
      });

      it('更新時整組取代選項並沿用既有選項列，沒帶選項就不動', async () => {
        const created = await createGroup([
          { catalogItemId: 'latte', priceAdjustment: '10' },
          { catalogItemId: 'mocha' },
          { catalogSectionId: 'drinks' },
        ]);
        const [latte, , drinks] = created.choices;

        const updated = await service.updateComboGroup(created.id, {
          choices: [
            { catalogSectionId: 'drinks' },
            { catalogItemId: 'tea' },
            { catalogItemId: 'latte' },
          ],
        });
        expect(updated.choices).toEqual([
          drinks,
          {
            id: expect.any(String),
            catalogItemId: 'tea',
            catalogSectionId: null,
            priceAdjustment: null,
          },
          { ...latte, priceAdjustment: null },
        ]);

        expect(
          await service.updateComboGroup(created.id, {
            displayName: name('附飲'),
            includedPrice: '90',
          }),
        ).toMatchObject({
          displayName: name('附飲'),
          includedPrice: '90.00',
          choices: updated.choices,
        });
        expect(
          await service.updateComboGroup(created.id, { includedPrice: null }),
        ).toMatchObject({ includedPrice: null });
      });

      it('選擇數量以合併後的值檢查，最多少於最少時拒絕', async () => {
        const choices = [{ catalogSectionId: 'coffee' }];
        expect(
          await errorCode(
            service.createComboGroup('set', {
              displayName,
              minSelectionCount: 2,
              choices,
            }),
          ),
        ).toBe('selectionCountInvalid');

        const { id } = await createGroup(choices);
        expect(
          await errorCode(
            service.updateComboGroup(id, { minSelectionCount: 2 }),
          ),
        ).toBe('selectionCountInvalid');
        expect(
          await service.updateComboGroup(id, {
            minSelectionCount: 2,
            maxSelectionCount: 2,
          }),
        ).toMatchObject({ minSelectionCount: 2, maxSelectionCount: 2 });
      });

      it('全部直接指定品項卻少於最少選擇數量時拒絕，含分類時不判斷', async () => {
        const counts = { minSelectionCount: 2, maxSelectionCount: 2 };
        expect(
          await errorCode(
            service.createComboGroup('set', {
              displayName,
              ...counts,
              choices: [{ catalogItemId: 'latte' }],
            }),
          ),
        ).toBe('catalogItemComboChoicesTooFew');
        expect(await service.comboGroups('set')).toEqual([]);

        const { id } = await createGroup([{ catalogItemId: 'latte' }]);
        expect(await errorCode(service.updateComboGroup(id, counts))).toBe(
          'catalogItemComboChoicesTooFew',
        );
        expect(
          await service.updateComboGroup(id, {
            ...counts,
            choices: [{ catalogSectionId: 'coffee' }],
          }),
        ).toMatchObject(counts);
        expect(
          await errorCode(
            service.updateComboGroup(id, {
              choices: [{ catalogItemId: 'latte' }],
            }),
          ),
        ).toBe('catalogItemComboChoicesTooFew');
      });

      it('每個選項沒有或同時指定品項與分類、選自己或目標不存在時拒絕', async () => {
        for (const [choice, code] of [
          [{}, 'catalogItemComboChoiceTargetRequired'],
          [
            { catalogItemId: 'latte', catalogSectionId: 'coffee' },
            'catalogItemComboChoiceTargetRequired',
          ],
          [{ catalogItemId: 'set' }, 'catalogItemComboChoiceSelf'],
          [
            { catalogItemId: 'missing' },
            'catalogItemComboChoiceTargetNotFound',
          ],
          [
            { catalogSectionId: 'missing' },
            'catalogItemComboChoiceTargetNotFound',
          ],
        ] as const)
          expect(await errorCode(createGroup([choice]))).toBe(code);
        expect(await db.select().from(catalogItemComboGroup)).toEqual([]);
      });

      it('品牌套餐不能引用獨家項目，獨家套餐可引用品牌與同門市的獨家項目', async () => {
        for (const choice of [
          { catalogItemId: 'local-cake' },
          { catalogSectionId: 'local' },
        ])
          expect(await errorCode(createGroup([choice]))).toBe(
            'catalogItemComboChoiceOwnerMismatch',
          );
        for (const choice of [
          { catalogItemId: 'other-cake' },
          { catalogSectionId: 'other-local' },
        ])
          expect(await errorCode(createGroup([choice], 'local-set'))).toBe(
            'catalogItemComboChoiceOwnerMismatch',
          );
        expect(
          (
            await createGroup(
              [
                { catalogItemId: 'local-cake' },
                { catalogSectionId: 'local' },
                { catalogItemId: 'latte' },
                { catalogSectionId: 'coffee' },
              ],
              'local-set',
            )
          ).choices,
        ).toHaveLength(4);
      });

      it('套餐的選項不能直接指定另一個套餐', async () => {
        await createGroup([{ catalogItemId: 'tea' }], 'mocha');

        expect(await errorCode(createGroup([{ catalogItemId: 'mocha' }]))).toBe(
          'catalogItemComboChoiceTargetIsCombo',
        );
        const { id } = await createGroup([{ catalogItemId: 'latte' }]);
        expect(
          await errorCode(
            service.updateComboGroup(id, {
              choices: [{ catalogItemId: 'mocha' }],
            }),
          ),
        ).toBe('catalogItemComboChoiceTargetIsCombo');
      });

      it('已被直接設為套餐選項或加購的品項不能變成套餐，並列出引用它的品項', async () => {
        await createGroup([{ catalogItemId: 'latte' }]);
        await service.updateItem('mocha', {
          addOns: [{ catalogItemId: 'latte' }, { catalogItemId: 'tea' }],
        });
        const referencing = async (catalogItemId: string) =>
          createGroup([{ catalogSectionId: 'coffee' }], catalogItemId).then(
            () => undefined,
            (error: { getResponse: () => Record<string, unknown> }) =>
              error.getResponse(),
          );

        const latte = await referencing('latte');
        expect(latte?.code).toBe('catalogItemComboReferenced');
        expect(latte?.catalogItems).toEqual(
          expect.arrayContaining([
            { id: 'mocha', name: '摩卡' },
            { id: 'set', name: '早餐套餐' },
          ]),
        );
        expect(await referencing('tea')).toMatchObject({
          code: 'catalogItemComboReferenced',
          catalogItems: [{ id: 'mocha', name: '摩卡' }],
        });
      });

      it('刪除群組時連帶刪除選項並回傳原本的選項', async () => {
        const created = await createGroup([{ catalogItemId: 'latte' }]);

        expect(await service.deleteComboGroup(created.id)).toEqual(created);
        expect(await db.select().from(catalogItemComboChoice)).toEqual([]);
      });

      it('品項或群組不存在時回找不到', async () => {
        for (const missing of [
          createGroup([{ catalogItemId: 'latte' }], 'missing'),
          service.comboGroups('missing'),
          service.reorderComboGroups('missing', []),
        ])
          expect(await errorCode(missing)).toBe('catalogItemNotFound');
        for (const missing of [
          service.updateComboGroup('missing', {}),
          service.deleteComboGroup('missing'),
        ])
          expect(await errorCode(missing)).toBe(
            'catalogItemComboGroupNotFound',
          );
      });

      it('建立與更新時，群組與選項的變更都以群組為對象寫入異動紀錄', async () => {
        await db.delete(auditLog);
        const { id } = await audited(
          'createComboGroup',
          'POST',
          { catalogItemId: 'set' },
          () => createGroup([{ catalogItemId: 'latte' }]),
        );
        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                action: 'create',
                resource: 'catalogItemComboGroup',
                resourceId: id,
                resourceLabel: displayName,
                ancestorIds: ['set'],
              }),
              expect.objectContaining({
                action: 'update',
                resource: 'catalogItemComboGroup',
                resourceId: id,
                changes: expect.objectContaining({
                  choiceCatalogItemId: { before: null, after: 'latte' },
                }),
              }),
            ]),
          ),
        );

        await db.delete(auditLog);
        await audited(
          'updateComboGroup',
          'PATCH',
          { catalogItemComboGroupId: id },
          () =>
            service.updateComboGroup(id, {
              includedPrice: '90',
              choices: [{ catalogItemId: 'latte', priceAdjustment: '10' }],
            }),
        );
        await vi.waitFor(async () => {
          const logs = await db.select().from(auditLog);
          expect(logs).toHaveLength(2);
          expect(logs).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                resourceId: id,
                changes: expect.objectContaining({
                  includedPrice: { before: null, after: '90.00' },
                }),
              }),
              expect.objectContaining({
                resourceId: id,
                changes: expect.objectContaining({
                  priceAdjustment: { before: null, after: '10.00' },
                }),
              }),
            ]),
          );
        });
      });
    });

    describe('deleteItem', () => {
      it('還有門市上架中時拒絕並列出門市，已下架的門市不算', async () => {
        await db.insert(menuItem).values([
          {
            id: 'biru-latte',
            menuId: 'menu',
            catalogItemId: 'latte',
          },
          {
            id: 'other-latte',
            menuId: 'other-menu',
            catalogItemId: 'latte',
          },
        ]);
        await db.insert(offer).values({
          id: 'other-latte-offer',
          menuItemId: 'other-latte',
          price: '120.00',
          availability: 'Discontinued',
        });

        const error = await service.deleteItem('latte').then(
          () => undefined,
          (error: { getResponse: () => Record<string, unknown> }) =>
            error.getResponse(),
        );

        expect(error).toMatchObject({
          code: 'catalogItemListed',
          organizations: [{ id: ORG, name: 'biru' }],
        });
        expect(await service.item('latte')).toMatchObject({ id: 'latte' });
        expect(
          await db.select({ id: menuItem.id }).from(menuItem),
        ).toHaveLength(2);
      });

      it('有預購券方案時拒絕', async () => {
        await db.insert(prepaidPlan).values({
          id: 'latte-plan',
          catalogItemId: 'latte',
          name: name('拿鐵寄杯'),
          paidQuantity: 10,
          unitPrice: '100.00',
        });

        await expect(service.deleteItem('latte')).rejects.toMatchObject({
          response: { code: 'catalogItemHasPrepaidPlan' },
        });

        await db.delete(prepaidPlan);
        await expect(service.deleteItem('latte')).resolves.toMatchObject({
          id: 'latte',
        });
      });

      it('只剩已下架的上架列時一起刪除，食譜留下但失去綁定', async () => {
        await db.insert(menuItem).values({
          id: 'other-latte',
          menuId: 'other-menu',
          catalogItemId: 'latte',
        });
        await db.insert(offer).values({
          id: 'other-latte-offer',
          menuItemId: 'other-latte',
          price: '120.00',
          availability: 'Discontinued',
        });
        await db.insert(recipe).values({
          id: 'other-latte-recipe',
          menuItemId: 'other-latte',
          organizationId: OTHER_ORG,
          name: name('拿鐵'),
        });

        expect(await service.deleteItem('latte')).toMatchObject({
          id: 'latte',
        });
        expect(await db.select({ id: menuItem.id }).from(menuItem)).toEqual([]);
        expect(await db.select({ id: offer.id }).from(offer)).toEqual([]);
        expect(
          await db
            .select({ id: recipe.id, menuItemId: recipe.menuItemId })
            .from(recipe),
        ).toEqual([{ id: 'other-latte-recipe', menuItemId: null }]);
      });

      it('沒有上架列時刪除，連同以它為加購目標的加購', async () => {
        await db.insert(catalogItemAddOn).values({
          id: 'mocha-latte',
          catalogItemId: 'mocha',
          addOnCatalogItemId: 'latte',
        });

        expect(await service.deleteItem('latte')).toMatchObject({
          id: 'latte',
        });
        expect(await errorCode(service.item('latte'))).toBe(
          'catalogItemNotFound',
        );
        expect(await db.select().from(catalogItemAddOn)).toEqual([]);
      });

      it('品項不存在時回找不到', async () => {
        expect(await errorCode(service.deleteItem('missing'))).toBe(
          'catalogItemNotFound',
        );
      });
    });
  });

  describe('catalog modifier groups', () => {
    beforeEach(async () => {
      await db.delete(modifier);
      await db.delete(catalogModifierGroup);
      await db.insert(catalogModifierGroup).values([
        {
          id: 'sugar',
          displayName: name('甜度'),
          minSelectionCount: 1,
          maxSelectionCount: 1,
          sortOrder: 0,
        },
        { id: 'toppings', displayName: name('加料'), sortOrder: 1 },
        {
          id: 'local-group',
          ownerOrganizationId: ORG,
          displayName: name('本店加料'),
          sortOrder: 0,
        },
      ]);
      await db.insert(catalogModifier).values([
        {
          id: 'half',
          catalogModifierGroupId: 'sugar',
          displayName: name('半糖'),
          sortOrder: 0,
        },
        {
          id: 'none',
          catalogModifierGroupId: 'sugar',
          displayName: name('無糖'),
          sortOrder: 1,
        },
        {
          id: 'pearl',
          catalogModifierGroupId: 'toppings',
          displayName: name('珍珠'),
          priceAdjustment: '10.00',
          sortOrder: 0,
        },
      ]);
    });

    const groupSortOrders = async () =>
      (await service.modifierGroups()).map(({ id, sortOrder }) => [
        id,
        sortOrder,
      ]);

    const modifierSortOrders = async (catalogModifierGroupId: string) =>
      (await service.modifiers(catalogModifierGroupId)).map(
        ({ id, sortOrder }) => [id, sortOrder],
      );

    const overrideModifier = async (
      catalogModifierId: string,
      menuId: string,
    ) => {
      await db.insert(modifier).values({
        id: `${menuId}-${catalogModifierId}`,
        menuId,
        catalogModifierId,
      });
    };

    const linkSugar = async () => {
      await db
        .insert(catalogItem)
        .values({ id: 'latte', name: name('拿鐵') })
        .onConflictDoNothing();
      await db.insert(catalogItemModifierGroup).values({
        id: 'latte-sugar',
        catalogItemId: 'latte',
        catalogModifierGroupId: 'sugar',
      });
    };

    const errorResponse = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: { getResponse: () => Record<string, unknown> }) =>
          error.getResponse(),
      );

    describe('createModifierGroup', () => {
      it('建立品牌群組，排在品牌群組最前面，不動獨家群組', async () => {
        const created = await service.createModifierGroup({
          displayName: name('冰塊'),
          minSelectionCount: 1,
          maxSelectionCount: 1,
        });

        expect(created).toMatchObject({
          ownerOrganizationId: null,
          minSelectionCount: 1,
          maxSelectionCount: 1,
          sortOrder: 0,
        });
        expect(await groupSortOrders()).toEqual([
          [created.id, 0],
          ['sugar', 1],
          ['toppings', 2],
          ['local-group', 0],
        ]);
      });

      it('最多選擇數量少於最少選擇數量時拒絕', async () => {
        expect(
          await errorCode(
            service.createModifierGroup({
              displayName: name('冰塊'),
              minSelectionCount: 2,
              maxSelectionCount: 1,
            }),
          ),
        ).toBe('selectionCountInvalid');
      });
    });

    describe('updateModifierGroup', () => {
      it('只改最多選擇數量時以現有的最少選擇數量檢查', async () => {
        await db
          .update(catalogModifierGroup)
          .set({ minSelectionCount: 2, maxSelectionCount: null })
          .where(eq(catalogModifierGroup.id, 'toppings'));

        expect(
          await errorCode(
            service.updateModifierGroup('toppings', { maxSelectionCount: 1 }),
          ),
        ).toBe('selectionCountInvalid');
        expect(
          await service.updateModifierGroup('toppings', {
            maxSelectionCount: 3,
          }),
        ).toMatchObject({ minSelectionCount: 2, maxSelectionCount: 3 });
      });

      it('群組已連結商品時，最少選擇數量不能調高到超過選項數', async () => {
        const raise = () =>
          service.updateModifierGroup('sugar', {
            minSelectionCount: 3,
            maxSelectionCount: null,
          });
        await linkSugar();
        expect(await errorCode(raise())).toBe('catalogModifiersTooFew');
        expect(
          await service.updateModifierGroup('sugar', {
            minSelectionCount: 2,
            maxSelectionCount: null,
          }),
        ).toMatchObject({ minSelectionCount: 2 });

        await db.delete(catalogItemModifierGroup);
        expect(await raise()).toMatchObject({ minSelectionCount: 3 });
      });

      it('選項本來就不夠的群組，仍可調低最少選擇數量或改名', async () => {
        await linkSugar();
        await db
          .update(catalogModifierGroup)
          .set({ minSelectionCount: 4, maxSelectionCount: null })
          .where(eq(catalogModifierGroup.id, 'sugar'));

        expect(
          await service.updateModifierGroup('sugar', {
            displayName: name('甜度'),
            minSelectionCount: 4,
          }),
        ).toMatchObject({ minSelectionCount: 4 });
        expect(
          await service.updateModifierGroup('sugar', { minSelectionCount: 3 }),
        ).toMatchObject({ minSelectionCount: 3 });
      });

      it('最多選擇數量可設為 null（不限）', async () => {
        expect(
          await service.updateModifierGroup('sugar', {
            maxSelectionCount: null,
          }),
        ).toMatchObject({ minSelectionCount: 1, maxSelectionCount: null });
      });

      it('群組不存在時回找不到', async () => {
        expect(
          await errorCode(
            service.updateModifierGroup('missing', { displayName: name('x') }),
          ),
        ).toBe('catalogModifierGroupNotFound');
      });
    });

    it('reorderModifierGroups 只重排品牌群組', async () => {
      await service.reorderModifierGroups(['local-group', 'toppings', 'sugar']);

      expect(await groupSortOrders()).toEqual([
        ['toppings', 0],
        ['sugar', 1],
        ['local-group', 0],
      ]);
    });

    it('modifierGroup 群組不存在時回找不到', async () => {
      expect(await errorCode(service.modifierGroup('missing'))).toBe(
        'catalogModifierGroupNotFound',
      );
    });

    describe('deleteModifierGroup', () => {
      it('還有品項連結時拒絕並列出品項', async () => {
        await db.insert(catalogItem).values({
          id: 'latte',
          catalogSectionId: 'coffee',
          name: name('拿鐵'),
        });
        await db.insert(catalogItemModifierGroup).values({
          id: 'latte-sugar',
          catalogItemId: 'latte',
          catalogModifierGroupId: 'sugar',
        });

        expect(
          await errorResponse(service.deleteModifierGroup('sugar')),
        ).toMatchObject({
          code: 'catalogModifierGroupLinked',
          catalogItems: [{ id: 'latte', name: '拿鐵' }],
        });
        expect(await service.modifierGroup('sugar')).toMatchObject({
          id: 'sugar',
        });
      });

      it('底下選項的門市覆寫列掛著食譜時拒絕並列出門市', async () => {
        await overrideModifier('half', 'menu');
        await overrideModifier('none', 'other-menu');
        await overrideModifier('half', 'other-menu');
        await db.insert(recipe).values([
          {
            id: 'half-recipe',
            modifierId: 'menu-half',
            organizationId: ORG,
            name: name('半糖'),
          },
          {
            id: 'none-recipe',
            modifierId: 'other-menu-none',
            organizationId: OTHER_ORG,
            name: name('無糖'),
          },
        ]);

        expect(
          await errorResponse(service.deleteModifierGroup('sugar')),
        ).toMatchObject({
          code: 'catalogModifierGroupInUse',
          organizations: [
            { id: ORG, name: 'biru' },
            { id: OTHER_ORG, name: 'other' },
          ],
        });
        expect(await modifierSortOrders('sugar')).toHaveLength(2);
        expect(
          await db.select({ id: modifier.id }).from(modifier),
        ).toHaveLength(3);
      });

      it('底下選項的覆寫列都沒有食譜時連同覆寫列一起刪除', async () => {
        await overrideModifier('half', 'menu');
        await overrideModifier('none', 'other-menu');

        expect(await service.deleteModifierGroup('sugar')).toMatchObject({
          id: 'sugar',
        });
        expect(await db.select({ id: modifier.id }).from(modifier)).toEqual([]);
      });

      it('群組外的選項還有條件指向群組內的選項時拒絕並列出', async () => {
        await db.insert(catalogModifierRule).values({
          id: 'pearl-requires-half',
          catalogModifierId: 'pearl',
          otherCatalogModifierId: 'half',
          kind: 'requires',
        });

        expect(
          await errorResponse(service.deleteModifierGroup('sugar')),
        ).toMatchObject({
          code: 'catalogModifierReferencedByRules',
          catalogModifiers: [{ id: 'pearl', name: '珍珠' }],
        });
        expect(await modifierSortOrders('sugar')).toHaveLength(2);
      });

      it('群組內選項之間與指向群組外的條件不擋刪除', async () => {
        await db.insert(catalogModifierRule).values([
          {
            id: 'none-excludes-half',
            catalogModifierId: 'none',
            otherCatalogModifierId: 'half',
            kind: 'excludes',
          },
          {
            id: 'half-requires-pearl',
            catalogModifierId: 'half',
            otherCatalogModifierId: 'pearl',
            kind: 'requires',
          },
        ]);

        expect(await service.deleteModifierGroup('sugar')).toMatchObject({
          id: 'sugar',
        });
        expect(await db.select().from(catalogModifierRule)).toEqual([]);
      });

      it('覆寫列掛在別的群組的選項上時不擋這個群組的刪除', async () => {
        await overrideModifier('pearl', 'menu');

        expect(await service.deleteModifierGroup('sugar')).toMatchObject({
          id: 'sugar',
        });
      });

      it('沒有連結與覆寫列時連同底下選項刪除', async () => {
        expect(await service.deleteModifierGroup('sugar')).toMatchObject({
          id: 'sugar',
        });
        expect(
          (await db.select().from(catalogModifier)).map(({ id }) => id),
        ).toEqual(['pearl']);
      });

      it('群組不存在時回找不到', async () => {
        expect(await errorCode(service.deleteModifierGroup('missing'))).toBe(
          'catalogModifierGroupNotFound',
        );
      });
    });

    describe('createModifier', () => {
      it('建立選項，排在群組最前面，不動其他群組', async () => {
        const created = await service.createModifier('sugar', {
          displayName: name('全糖'),
          priceAdjustment: '5.00',
        });

        expect(created).toMatchObject({
          catalogModifierGroupId: 'sugar',
          priceAdjustment: '5.00',
          sortOrder: 0,
        });
        expect(await modifierSortOrders('sugar')).toEqual([
          [created.id, 0],
          ['half', 1],
          ['none', 2],
        ]);
        expect(await modifierSortOrders('toppings')).toEqual([['pearl', 0]]);
      });

      it('建立時寫入自備杯、杯型與封口', async () => {
        expect(
          await service.createModifier('sugar', {
            displayName: name('自備杯'),
            customerProvidedCup: true,
            cupSize: '16oz',
            cupSeal: 'lid',
          }),
        ).toMatchObject({
          customerProvidedCup: true,
          cupSize: '16oz',
          cupSeal: 'lid',
        });
      });

      it('群組不存在時回找不到', async () => {
        expect(
          await errorCode(
            service.createModifier('missing', { displayName: name('全糖') }),
          ),
        ).toBe('catalogModifierGroupNotFound');
      });
    });

    describe('modifiers', () => {
      it('依排序列出群組的選項，原樣回傳漏網的 data URL', async () => {
        await db
          .update(catalogModifier)
          .set({ image: 'data:image/png;base64,AAAA' })
          .where(eq(catalogModifier.id, 'half'));

        const modifiers = await service.modifiers('sugar');

        expect(modifiers.map(({ id }) => id)).toEqual(['half', 'none']);
        expect(modifiers[0].image).toBe('data:image/png;base64,AAAA');
      });

      it('群組不存在時回找不到', async () => {
        expect(await errorCode(service.modifiers('missing'))).toBe(
          'catalogModifierGroupNotFound',
        );
      });

      it('allModifiers 一次列出所有群組的選項，群組內的順序與 modifiers 相同', async () => {
        await db
          .update(catalogModifier)
          .set({ sortOrder: 2 })
          .where(eq(catalogModifier.id, 'half'));

        const modifiers = await service.allModifiers();
        const ofGroup = (groupId: string) =>
          modifiers.filter(
            ({ catalogModifierGroupId }) => catalogModifierGroupId === groupId,
          );

        expect(ofGroup('sugar').map(({ id }) => id)).toEqual(['none', 'half']);
        for (const groupId of ['sugar', 'toppings'])
          expect(ofGroup(groupId)).toEqual(await service.modifiers(groupId));
      });
    });

    describe('updateModifier', () => {
      it('更新名稱與建議加價', async () => {
        expect(
          await service.updateModifier('pearl', {
            displayName: name('黑糖珍珠'),
            priceAdjustment: null,
          }),
        ).toMatchObject({
          displayName: name('黑糖珍珠'),
          priceAdjustment: null,
        });
      });

      it('以 null 清除杯型與封口', async () => {
        await db
          .update(catalogModifier)
          .set({ cupSize: '16oz', cupSeal: 'film' })
          .where(eq(catalogModifier.id, 'pearl'));

        expect(
          await service.updateModifier('pearl', {
            cupSize: null,
            cupSeal: null,
          }),
        ).toMatchObject({ cupSize: null, cupSeal: null });
      });

      it('只更新送出的杯子欄位，其他欄位不變', async () => {
        await db
          .update(catalogModifier)
          .set({ customerProvidedCup: true, cupSeal: 'lid' })
          .where(eq(catalogModifier.id, 'pearl'));

        expect(
          await service.updateModifier('pearl', { cupSize: '16oz' }),
        ).toMatchObject({
          customerProvidedCup: true,
          cupSize: '16oz',
          cupSeal: 'lid',
        });
      });

      it('只收 catalogModifier 的上傳網址，沒送時保留原圖，null 才清除', async () => {
        const image = storedImageUrl('catalogModifier');

        expect(await service.updateModifier('pearl', { image })).toMatchObject({
          image,
        });
        for (const rejected of [
          storedImageUrl('modifier'),
          'data:image/webp;base64,UklGRg==',
        ])
          expect(
            await errorCode(
              service.updateModifier('pearl', { image: rejected }),
            ),
          ).toBe('imageUrlNotAllowed');
        expect(
          await service.updateModifier('pearl', {
            displayName: name('黑糖珍珠'),
          }),
        ).toMatchObject({ image });
        expect(
          await service.updateModifier('pearl', { image: null }),
        ).toMatchObject({ image: null });
      });

      it('選項不存在時回找不到', async () => {
        expect(
          await errorCode(
            service.updateModifier('missing', { displayName: name('x') }),
          ),
        ).toBe('catalogModifierNotFound');
      });
    });

    it('reorderModifiers 只重排該群組的選項', async () => {
      await service.reorderModifiers('sugar', ['none', 'half', 'pearl']);

      expect(await modifierSortOrders('sugar')).toEqual([
        ['none', 0],
        ['half', 1],
      ]);
      expect(await modifierSortOrders('toppings')).toEqual([['pearl', 0]]);
    });

    it('modifier 選項不存在時回找不到', async () => {
      expect(await errorCode(service.modifier('missing'))).toBe(
        'catalogModifierNotFound',
      );
    });

    describe('modifier rules', () => {
      const ruleRows = () =>
        db
          .select({
            catalogModifierId: catalogModifierRule.catalogModifierId,
            otherCatalogModifierId: catalogModifierRule.otherCatalogModifierId,
            kind: catalogModifierRule.kind,
          })
          .from(catalogModifierRule)
          .orderBy(
            asc(catalogModifierRule.catalogModifierId),
            asc(catalogModifierRule.otherCatalogModifierId),
          );

      it('建立選項時一併寫入需要與排除的選項，讀取與列表都回傳', async () => {
        const created = await service.createModifier('toppings', {
          displayName: name('奶蓋'),
          requiresModifierIds: ['none', 'half'],
          excludesModifierIds: ['pearl'],
        });

        const ruleIds = {
          requiresModifierIds: ['half', 'none'],
          excludesModifierIds: ['pearl'],
        };
        expect(created).toMatchObject(ruleIds);
        expect(await service.modifier(created.id)).toMatchObject(ruleIds);
        expect(
          (await service.modifiers('toppings')).map(
            ({ id, requiresModifierIds, excludesModifierIds }) => [
              id,
              requiresModifierIds,
              excludesModifierIds,
            ],
          ),
        ).toEqual([
          [created.id, ['half', 'none'], ['pearl']],
          ['pearl', [], []],
        ]);
      });

      it('更新時各自整組取代，沒帶的種類保留，換種類時改寫同一對，不動其他選項', async () => {
        await db.insert(catalogModifierRule).values([
          {
            id: 'pearl-half',
            catalogModifierId: 'pearl',
            otherCatalogModifierId: 'half',
            kind: 'requires',
          },
          {
            id: 'none-half',
            catalogModifierId: 'none',
            otherCatalogModifierId: 'half',
            kind: 'excludes',
          },
        ]);

        expect(
          await service.updateModifier('pearl', {
            excludesModifierIds: ['none'],
          }),
        ).toMatchObject({
          requiresModifierIds: ['half'],
          excludesModifierIds: ['none'],
        });
        expect(
          await service.updateModifier('pearl', {
            requiresModifierIds: ['none'],
          }),
        ).toMatchObject({
          requiresModifierIds: ['none'],
          excludesModifierIds: [],
        });
        expect(
          await service.updateModifier('pearl', { displayName: name('珍珠') }),
        ).toMatchObject({ requiresModifierIds: ['none'] });
        expect(
          await service.updateModifier('pearl', { requiresModifierIds: [] }),
        ).toMatchObject({ requiresModifierIds: [], excludesModifierIds: [] });
        expect(await ruleRows()).toEqual([
          {
            catalogModifierId: 'none',
            otherCatalogModifierId: 'half',
            kind: 'excludes',
          },
        ]);
      });

      it('拒絕指向自己、同一個選項同時需要又排除，或對方已有反向條件，不寫入任何變更', async () => {
        await db.insert(catalogModifierRule).values({
          id: 'half-pearl',
          catalogModifierId: 'half',
          otherCatalogModifierId: 'pearl',
          kind: 'excludes',
        });

        for (const body of [
          { requiresModifierIds: ['pearl'] },
          { requiresModifierIds: ['none'], excludesModifierIds: ['none'] },
          { excludesModifierIds: ['half'] },
        ])
          expect(
            await errorCode(
              service.updateModifier('pearl', {
                displayName: name('黑糖珍珠'),
                ...body,
              }),
            ),
          ).toBe('catalogModifierRuleInvalid');
        expect(await ruleRows()).toEqual([
          {
            catalogModifierId: 'half',
            otherCatalogModifierId: 'pearl',
            kind: 'excludes',
          },
        ]);
        expect((await service.modifier('pearl')).displayName).toEqual(
          name('珍珠'),
        );
      });

      it('選項不存在時回找不到', async () => {
        expect(
          await errorCode(
            service.updateModifier('pearl', {
              requiresModifierIds: ['half', 'missing'],
            }),
          ),
        ).toBe('catalogModifierNotFound');
        expect(
          await errorCode(
            service.createModifier('toppings', {
              displayName: name('奶蓋'),
              excludesModifierIds: ['missing'],
            }),
          ),
        ).toBe('catalogModifierNotFound');
        expect(await ruleRows()).toEqual([]);
      });

      it('品牌選項只能對品牌選項設條件，獨家選項可再對同門市獨家群組的選項設條件', async () => {
        await db.insert(catalogModifierGroup).values({
          id: 'other-group',
          ownerOrganizationId: OTHER_ORG,
          displayName: name('他店加料'),
        });
        await db.insert(catalogModifier).values([
          {
            id: 'local-boba',
            catalogModifierGroupId: 'local-group',
            displayName: name('波霸'),
          },
          {
            id: 'local-jelly',
            catalogModifierGroupId: 'local-group',
            displayName: name('仙草'),
          },
          {
            id: 'other-boba',
            catalogModifierGroupId: 'other-group',
            displayName: name('波霸'),
          },
        ]);

        expect(
          await errorCode(
            service.updateModifier('pearl', {
              excludesModifierIds: ['local-boba'],
            }),
          ),
        ).toBe('catalogModifierRuleOwnerMismatch');
        expect(
          await errorCode(
            service.createModifier('toppings', {
              displayName: name('奶蓋'),
              requiresModifierIds: ['local-boba'],
            }),
          ),
        ).toBe('catalogModifierRuleOwnerMismatch');
        expect(
          await errorCode(
            service.updateModifier('local-boba', {
              requiresModifierIds: ['other-boba'],
            }),
          ),
        ).toBe('catalogModifierRuleOwnerMismatch');
        expect(await ruleRows()).toEqual([]);
        expect(
          await service.updateModifier('local-boba', {
            requiresModifierIds: ['half'],
            excludesModifierIds: ['local-jelly'],
          }),
        ).toMatchObject({
          requiresModifierIds: ['half'],
          excludesModifierIds: ['local-jelly'],
        });
      });

      it('刪除選項時連帶刪除它自己的條件，並回傳原本的條件', async () => {
        await db.insert(catalogModifierRule).values({
          id: 'pearl-half',
          catalogModifierId: 'pearl',
          otherCatalogModifierId: 'half',
          kind: 'requires',
        });

        expect(await service.deleteModifier('pearl')).toMatchObject({
          requiresModifierIds: ['half'],
          excludesModifierIds: [],
        });
        expect(await ruleRows()).toEqual([]);
      });

      it('PATCH 只帶條件時，以選項為對象寫入異動紀錄', async () => {
        await db.delete(auditLog);
        const body = { excludesModifierIds: ['half'] };
        const request = {
          body,
          method: 'PATCH',
          params: { catalogModifierId: 'pearl' },
          user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
        };
        const handler: unknown = Reflect.get(
          AdminCatalogController.prototype,
          'updateModifier',
        );
        const context = {
          getClass: () => AdminCatalogController,
          getHandler: () => handler,
          getType: () => 'http',
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;
        const next: CallHandler = {
          handle: () => from(service.updateModifier('pearl', body)),
        };

        await lastValueFrom(
          new AuditInterceptor(
            new Reflector(),
            db as unknown as DrizzleDB,
          ).intercept(context, next),
        );

        await vi.waitFor(async () =>
          expect(await db.select().from(auditLog)).toEqual([
            expect.objectContaining({
              action: 'update',
              resource: 'catalogModifier',
              resourceId: 'pearl',
              resourceLabel: name('珍珠'),
              changes: expect.objectContaining({
                otherCatalogModifierId: { before: null, after: 'half' },
                kind: { before: null, after: 'excludes' },
              }),
            }),
          ]),
        );
      });
    });

    describe('deleteModifier', () => {
      it('群組已連結商品時，不能刪到選項少於最少選擇數量', async () => {
        await linkSugar();
        expect(await service.deleteModifier('half')).toMatchObject({
          id: 'half',
        });
        expect(await errorCode(service.deleteModifier('none'))).toBe(
          'catalogModifiersTooFew',
        );
        expect(await service.modifier('none')).toMatchObject({ id: 'none' });

        await db.delete(catalogItemModifierGroup);
        expect(await service.deleteModifier('none')).toMatchObject({
          id: 'none',
        });
      });

      it('門市覆寫列掛著食譜時拒絕並列出門市', async () => {
        await overrideModifier('half', 'menu');
        await overrideModifier('half', 'other-menu');
        await db.insert(recipe).values({
          id: 'half-recipe',
          modifierId: 'menu-half',
          organizationId: ORG,
          name: name('半糖'),
        });

        expect(
          await errorResponse(service.deleteModifier('half')),
        ).toMatchObject({
          code: 'catalogModifierInUse',
          organizations: [{ id: ORG, name: 'biru' }],
        });
        expect(await service.modifier('half')).toMatchObject({ id: 'half' });
        expect(
          await db.select({ id: modifier.id }).from(modifier),
        ).toHaveLength(2);
      });

      it('覆寫列沒有食譜時連同覆寫列一起刪除，其他選項的覆寫列留著', async () => {
        await overrideModifier('half', 'menu');
        await overrideModifier('none', 'menu');

        expect(await service.deleteModifier('half')).toMatchObject({
          id: 'half',
        });
        expect(await db.select({ id: modifier.id }).from(modifier)).toEqual([
          { id: 'menu-none' },
        ]);
      });

      it('其他選項還有條件指向它時拒絕並列出', async () => {
        await db.insert(catalogModifierRule).values([
          {
            id: 'pearl-requires-half',
            catalogModifierId: 'pearl',
            otherCatalogModifierId: 'half',
            kind: 'requires',
          },
          {
            id: 'none-excludes-half',
            catalogModifierId: 'none',
            otherCatalogModifierId: 'half',
            kind: 'excludes',
          },
        ]);

        expect(
          await errorResponse(service.deleteModifier('half')),
        ).toMatchObject({
          code: 'catalogModifierReferencedByRules',
          catalogModifiers: [
            { id: 'none', name: '無糖' },
            { id: 'pearl', name: '珍珠' },
          ],
        });
        expect(await service.modifier('half')).toMatchObject({ id: 'half' });
      });

      it('沒有覆寫列時刪除並回傳該列', async () => {
        await overrideModifier('none', 'menu');

        expect(await service.deleteModifier('half')).toMatchObject({
          id: 'half',
        });
        expect(await modifierSortOrders('sugar')).toEqual([['none', 1]]);
      });

      it('選項不存在時回找不到', async () => {
        expect(await errorCode(service.deleteModifier('missing'))).toBe(
          'catalogModifierNotFound',
        );
      });
    });
  });
  describe('promote', () => {
    beforeEach(async () => {
      await db.delete(modifier);
      await db.delete(catalogModifierGroup);
      await db.insert(catalogModifierGroup).values([
        { id: 'sugar', displayName: name('甜度'), sortOrder: 0 },
        { id: 'toppings', displayName: name('加料'), sortOrder: 1 },
        {
          id: 'local-group',
          ownerOrganizationId: ORG,
          displayName: name('本店加料'),
          sortOrder: 0,
        },
        {
          id: 'other-group',
          ownerOrganizationId: OTHER_ORG,
          displayName: name('他店加料'),
          sortOrder: 0,
        },
      ]);
      await db.insert(catalogItem).values([
        {
          id: 'tea',
          catalogSectionId: 'drinks',
          name: name('紅茶'),
          sortOrder: 0,
        },
        {
          id: 'local-cake',
          ownerOrganizationId: ORG,
          catalogSectionId: 'drinks',
          name: name('本店蛋糕'),
          sortOrder: 1,
        },
      ]);
    });

    const errorResponse = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: { getResponse: () => Record<string, unknown> }) =>
          error.getResponse(),
      );

    const rowsOf = async (
      table: typeof catalogSection | typeof catalogModifierGroup,
    ) =>
      Object.fromEntries(
        (
          await db
            .select({
              id: table.id,
              ownerOrganizationId: table.ownerOrganizationId,
              sortOrder: table.sortOrder,
            })
            .from(table)
        ).map(({ id, ownerOrganizationId, sortOrder }) => [
          id,
          [ownerOrganizationId, sortOrder],
        ]),
      );

    it('把獨家分類升級為品牌，排在品牌分類最前面，不動獨家分類', async () => {
      expect(await service.promoteSection('local')).toMatchObject({
        id: 'local',
        ownerOrganizationId: null,
        sortOrder: 0,
      });
      expect(await rowsOf(catalogSection)).toEqual({
        local: [null, 0],
        drinks: [null, 1],
        coffee: [null, 2],
        'other-local': [OTHER_ORG, 0],
      });
    });

    it('把獨家群組升級為品牌，排在品牌群組最前面，不動獨家群組', async () => {
      expect(await service.promoteModifierGroup('local-group')).toMatchObject({
        id: 'local-group',
        ownerOrganizationId: null,
        sortOrder: 0,
      });
      expect(await rowsOf(catalogModifierGroup)).toEqual({
        'local-group': [null, 0],
        sugar: [null, 1],
        toppings: [null, 2],
        'other-group': [OTHER_ORG, 0],
      });
    });

    it('把獨家品項升級為品牌，不動分類內的排序', async () => {
      await db.insert(catalogItemModifierGroup).values({
        id: 'cake-sugar',
        catalogItemId: 'local-cake',
        catalogModifierGroupId: 'sugar',
      });
      await db.insert(catalogItemAddOn).values({
        id: 'cake-tea',
        catalogItemId: 'local-cake',
        addOnCatalogItemId: 'tea',
        sortOrder: 0,
      });

      expect(await service.promoteItem('local-cake')).toMatchObject({
        id: 'local-cake',
        ownerOrganizationId: null,
        sortOrder: 1,
        modifierGroupIds: ['sugar'],
        excludedModifierIds: [],
        addOns: [{ catalogItemId: 'tea', catalogSectionId: null, price: null }],
      });
      expect(
        (await service.items('drinks')).map(
          ({ id, ownerOrganizationId, sortOrder }) => [
            id,
            ownerOrganizationId,
            sortOrder,
          ],
        ),
      ).toEqual([
        ['tea', null, 0],
        ['local-cake', null, 1],
      ]);
    });

    it('已是品牌項目時原樣回傳', async () => {
      expect(await service.promoteSection('coffee')).toMatchObject({
        id: 'coffee',
        ownerOrganizationId: null,
        sortOrder: 1,
      });
      expect(await service.promoteModifierGroup('toppings')).toMatchObject({
        id: 'toppings',
        sortOrder: 1,
      });
      expect(await service.promoteItem('tea')).toMatchObject({
        id: 'tea',
        ownerOrganizationId: null,
      });
      expect(await rowsOf(catalogSection)).toEqual({
        drinks: [null, 0],
        coffee: [null, 1],
        local: [ORG, 0],
        'other-local': [OTHER_ORG, 0],
      });
    });

    it('不存在時回找不到', async () => {
      expect(await errorCode(service.promoteSection('missing'))).toBe(
        'catalogSectionNotFound',
      );
      expect(await errorCode(service.promoteItem('missing'))).toBe(
        'catalogItemNotFound',
      );
      expect(await errorCode(service.promoteModifierGroup('missing'))).toBe(
        'catalogModifierGroupNotFound',
      );
    });

    it('上層分類仍是獨家時拒絕並列出上層分類', async () => {
      await db.insert(catalogSection).values({
        id: 'local-child',
        ownerOrganizationId: ORG,
        parentCatalogSectionId: 'local',
        name: name('本店子分類'),
      });

      expect(
        await errorResponse(service.promoteSection('local-child')),
      ).toMatchObject({
        code: 'catalogPromotionBlocked',
        dependencies: [
          { kind: 'catalogSection', id: 'local', name: '本店限定' },
        ],
      });
      expect(await rowsOf(catalogSection)).toMatchObject({
        'local-child': [ORG, 0],
        drinks: [null, 0],
      });
    });

    it('品項的分類、群組或加購目標仍是獨家時拒絕並依序列出', async () => {
      await db.insert(catalogSection).values({
        id: 'local-snacks',
        ownerOrganizationId: ORG,
        name: name('本店點心'),
      });
      await db.insert(catalogItem).values({
        id: 'local-latte',
        ownerOrganizationId: ORG,
        catalogSectionId: 'local',
        name: name('本店拿鐵'),
      });
      await db.insert(catalogItemModifierGroup).values([
        {
          id: 'latte-local-group',
          catalogItemId: 'local-latte',
          catalogModifierGroupId: 'local-group',
          sortOrder: 1,
        },
        {
          id: 'latte-sugar',
          catalogItemId: 'local-latte',
          catalogModifierGroupId: 'sugar',
          sortOrder: 0,
        },
      ]);
      await db.insert(catalogItemAddOn).values([
        {
          id: 'latte-snacks',
          catalogItemId: 'local-latte',
          addOnCatalogSectionId: 'local-snacks',
          sortOrder: 0,
        },
        {
          id: 'latte-tea',
          catalogItemId: 'local-latte',
          addOnCatalogItemId: 'tea',
          sortOrder: 1,
        },
        {
          id: 'latte-cake',
          catalogItemId: 'local-latte',
          addOnCatalogItemId: 'local-cake',
          sortOrder: 2,
        },
        {
          id: 'latte-drinks',
          catalogItemId: 'local-latte',
          addOnCatalogSectionId: 'drinks',
          sortOrder: 3,
        },
      ]);

      const response = await errorResponse(service.promoteItem('local-latte'));

      expect(response).toMatchObject({ code: 'catalogPromotionBlocked' });
      expect(response?.dependencies).toEqual([
        { kind: 'catalogSection', id: 'local', name: '本店限定' },
        { kind: 'catalogModifierGroup', id: 'local-group', name: '本店加料' },
        { kind: 'catalogItem', id: 'local-cake', name: '本店蛋糕' },
        { kind: 'catalogSection', id: 'local-snacks', name: '本店點心' },
      ]);
      expect((await service.item('local-latte')).ownerOrganizationId).toBe(ORG);
    });

    it('套餐選項引用的獨家品項或分類也要先升級，和加購重複時只列一次', async () => {
      await db.insert(catalogSection).values({
        id: 'local-snacks',
        ownerOrganizationId: ORG,
        name: name('本店點心'),
      });
      await db.insert(catalogItem).values({
        id: 'local-set',
        ownerOrganizationId: ORG,
        catalogSectionId: 'drinks',
        name: name('本店套餐'),
      });
      await service.updateItem('local-set', {
        addOns: [{ catalogItemId: 'local-cake' }],
      });
      const { id } = await service.createComboGroup('local-set', {
        displayName: name('點心'),
        choices: [
          { catalogSectionId: 'local-snacks' },
          { catalogItemId: 'tea' },
          { catalogItemId: 'local-cake' },
        ],
      });

      expect(
        (await errorResponse(service.promoteItem('local-set')))?.dependencies,
      ).toEqual([
        { kind: 'catalogItem', id: 'local-cake', name: '本店蛋糕' },
        { kind: 'catalogSection', id: 'local-snacks', name: '本店點心' },
      ]);

      await service.updateItem('local-set', { addOns: [] });
      await service.updateComboGroup(id, {
        choices: [{ catalogItemId: 'tea' }],
      });
      expect(await service.promoteItem('local-set')).toMatchObject({
        ownerOrganizationId: null,
      });
    });

    it('品項停用的選項屬於未連結的獨家群組時拒絕並列出該群組', async () => {
      await db.insert(catalogModifier).values([
        {
          id: 'local-boba',
          catalogModifierGroupId: 'local-group',
          displayName: name('波霸'),
        },
        {
          id: 'pearl',
          catalogModifierGroupId: 'toppings',
          displayName: name('珍珠'),
        },
      ]);
      await db.insert(catalogItemExcludedModifier).values([
        {
          id: 'cake-boba',
          catalogItemId: 'local-cake',
          catalogModifierId: 'local-boba',
        },
        {
          id: 'cake-pearl',
          catalogItemId: 'local-cake',
          catalogModifierId: 'pearl',
        },
      ]);

      const response = await errorResponse(service.promoteItem('local-cake'));

      expect(response).toMatchObject({ code: 'catalogPromotionBlocked' });
      expect(response?.dependencies).toEqual([
        { kind: 'catalogModifierGroup', id: 'local-group', name: '本店加料' },
      ]);
      expect((await service.item('local-cake')).ownerOrganizationId).toBe(ORG);
    });

    describe('群組內選項的規則', () => {
      beforeEach(async () => {
        await db.insert(catalogModifierGroup).values({
          id: 'local-group-2',
          ownerOrganizationId: ORG,
          displayName: name('本店糖漿'),
          sortOrder: 1,
        });
        await db.insert(catalogModifier).values([
          {
            id: 'local-pearl',
            catalogModifierGroupId: 'local-group',
            displayName: name('本店珍珠'),
          },
          {
            id: 'local-jelly',
            catalogModifierGroupId: 'local-group',
            displayName: name('本店仙草'),
          },
          {
            id: 'local-syrup',
            catalogModifierGroupId: 'local-group-2',
            displayName: name('本店糖漿'),
          },
          {
            id: 'other-syrup',
            catalogModifierGroupId: 'other-group',
            displayName: name('他店糖漿'),
          },
          {
            id: 'half',
            catalogModifierGroupId: 'sugar',
            displayName: name('半糖'),
          },
        ]);
      });

      it('選項的規則指向其他獨家群組的選項時拒絕並列出那些群組', async () => {
        await db.insert(catalogModifierRule).values([
          {
            id: 'pearl-requires-syrup',
            catalogModifierId: 'local-pearl',
            otherCatalogModifierId: 'local-syrup',
            kind: 'requires',
          },
          {
            id: 'jelly-excludes-syrup',
            catalogModifierId: 'local-jelly',
            otherCatalogModifierId: 'local-syrup',
            kind: 'excludes',
          },
          {
            id: 'jelly-excludes-other-syrup',
            catalogModifierId: 'local-jelly',
            otherCatalogModifierId: 'other-syrup',
            kind: 'excludes',
          },
        ]);

        const response = await errorResponse(
          service.promoteModifierGroup('local-group'),
        );

        expect(response).toMatchObject({ code: 'catalogPromotionBlocked' });
        expect(response?.dependencies).toEqual([
          {
            kind: 'catalogModifierGroup',
            id: 'other-group',
            name: '他店加料',
          },
          {
            kind: 'catalogModifierGroup',
            id: 'local-group-2',
            name: '本店糖漿',
          },
        ]);
        expect((await rowsOf(catalogModifierGroup))['local-group']).toEqual([
          ORG,
          0,
        ]);
      });

      it('規則只指向同群組或品牌群組的選項時照常升級', async () => {
        await db.insert(catalogModifierRule).values([
          {
            id: 'pearl-excludes-jelly',
            catalogModifierId: 'local-pearl',
            otherCatalogModifierId: 'local-jelly',
            kind: 'excludes',
          },
          {
            id: 'pearl-requires-half',
            catalogModifierId: 'local-pearl',
            otherCatalogModifierId: 'half',
            kind: 'requires',
          },
          {
            id: 'syrup-requires-pearl',
            catalogModifierId: 'local-syrup',
            otherCatalogModifierId: 'local-pearl',
            kind: 'requires',
          },
        ]);

        expect(await service.promoteModifierGroup('local-group')).toMatchObject(
          { id: 'local-group', ownerOrganizationId: null },
        );
      });
    });

    it('同一個獨家分類既是所在分類也是加購分類時只列一次', async () => {
      await db.insert(catalogItem).values({
        id: 'local-latte',
        ownerOrganizationId: ORG,
        catalogSectionId: 'local',
        name: name('本店拿鐵'),
      });
      await db.insert(catalogItemAddOn).values({
        id: 'latte-local',
        catalogItemId: 'local-latte',
        addOnCatalogSectionId: 'local',
        sortOrder: 0,
      });

      expect(
        (await errorResponse(service.promoteItem('local-latte')))?.dependencies,
      ).toEqual([{ kind: 'catalogSection', id: 'local', name: '本店限定' }]);
    });

    it('POST promote 以品項為對象寫入異動紀錄', async () => {
      await db.delete(auditLog);
      const request = {
        body: {},
        method: 'POST',
        params: { catalogItemId: 'local-cake' },
        user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
      };
      const handler: unknown = Reflect.get(
        AdminCatalogController.prototype,
        'promoteItem',
      );
      const context = {
        getClass: () => AdminCatalogController,
        getHandler: () => handler,
        getType: () => 'http',
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;
      const next: CallHandler = {
        handle: () => from(service.promoteItem('local-cake')),
      };

      await lastValueFrom(
        new AuditInterceptor(
          new Reflector(),
          db as unknown as DrizzleDB,
        ).intercept(context, next),
      );

      await vi.waitFor(async () =>
        expect(await db.select().from(auditLog)).toEqual([
          expect.objectContaining({
            action: 'update',
            resource: 'catalogItem',
            resourceId: 'local-cake',
            resourceLabel: name('本店蛋糕'),
            changes: expect.objectContaining({
              ownerOrganizationId: { before: ORG, after: null },
            }),
          }),
        ]),
      );
    });
  });
});

describe('CatalogService.updateSection 鎖定', () => {
  it('讀現有分類時以 no key update 鎖住該列後才更新', async () => {
    const calls: string[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: (strength: string) => {
              calls.push(`lock:${strength}`);
              return Promise.resolve([{ ownerOrganizationId: null }]);
            },
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => {
              calls.push('update');
              return Promise.resolve([{ id: 'drinks' }]);
            },
          }),
        }),
      }),
    };
    const db = {
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    };
    const service = new CatalogService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
    );

    await service.updateSection('drinks', { name: name('飲品') });

    expect(calls).toEqual(['lock:no key update', 'update']);
  });
});
