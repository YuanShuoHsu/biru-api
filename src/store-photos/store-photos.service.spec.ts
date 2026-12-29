import { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';

import {
  FakeImageStorageService,
  FakeMediaStorageService,
  storedImageUrl,
  storedMediaUrl,
} from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { storePhoto } from '../db/schema/store-photos.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { UpdateStorePhotoDto } from './dto/create-store-photo.dto.js';
import { StorePhotosService } from './store-photos.service.js';

describe('StorePhotosService.findAll alt', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: StorePhotosService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new StorePhotosService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
    );
    await client.exec('truncate store_photo');
    await db.insert(storePhoto).values([
      {
        id: 'bar',
        image: 'bar.jpg',
        alt: { en: 'Coffee bar', 'zh-TW': '吧台' },
        sortOrder: 0,
      },
      {
        id: 'patio',
        image: 'patio.jpg',
        alt: { en: 'Patio', 'zh-TW': '中庭' },
        sortOrder: 1,
      },
      { id: 'door', image: 'door.jpg', alt: { 'zh-TW': '門口' }, sortOrder: 2 },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const photoIds = async (
    query: Parameters<StorePhotosService['findAll']>[0],
  ) => (await service.findAll(query)).data.map(({ id }) => id);

  it.each(['zh', 'TW', 'en', '"'])(
    '快速搜尋 %s 不會因為語系鍵或 JSON 符號命中',
    async (value) => {
      expect(await photoIds({ quickFilterValue: value })).toEqual([]);
    },
  );

  it('快速搜尋與篩選以替代文字命中', async () => {
    expect(await photoIds({ quickFilterValue: '中庭' })).toEqual(['patio']);
    expect(await photoIds({ quickFilterValue: 'bar' })).toEqual(['bar']);
    expect(
      await photoIds({
        filterField: 'alt',
        filterOperator: 'equals',
        filterValue: '門口',
      }),
    ).toEqual(['door']);
    expect(
      await photoIds({
        filterField: 'alt',
        filterOperator: 'doesNotEqual',
        filterValue: 'Patio',
      }),
    ).toEqual(['bar', 'door']);
  });

  it('依替代文字排序時取目前語系的文字', async () => {
    expect(await photoIds({ sortBy: 'alt', sortDirection: 'asc' })).toEqual([
      'patio',
      'bar',
      'door',
    ]);
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as I18nContext);
    expect(await photoIds({ sortBy: 'alt', sortDirection: 'asc' })).toEqual([
      'bar',
      'patio',
      'door',
    ]);
  });

  it('更新不存在的門市照片並帶新圖片時回 404', async () => {
    await expect(
      service.update('missing', { image: storedImageUrl('storePhoto') }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('更新時拒絕 data URL，原圖不變', async () => {
    await expect(
      service.update('door', { image: 'data:image/jpeg;base64,/9j/4AAQ' }),
    ).rejects.toMatchObject({ response: { code: 'imageUrlNotAllowed' } });
    expect((await service.findAllActive('zh-TW')).at(-1)).toMatchObject({
      id: 'door',
      imageUrl: 'door.jpg',
    });
  });

  it('更新時只寫入有送的欄位，沒送圖片就保留原圖', async () => {
    try {
      const updated = await service.update(
        'door',
        plainToInstance(UpdateStorePhotoDto, { isActive: false }),
      );
      expect(updated).toMatchObject({
        id: 'door',
        isActive: false,
        sortOrder: 2,
        alt: { 'zh-TW': '門口' },
      });
      expect(
        (
          await db.query.storePhoto.findFirst({
            where: (t, { eq }) => eq(t.id, 'door'),
          })
        )?.image,
      ).toBe('door.jpg');
    } finally {
      await service.update('door', { isActive: true });
    }
  });

  it('空的更新不寫入，回傳現有資料；找不到時回 404', async () => {
    const empty = plainToInstance(UpdateStorePhotoDto, {});

    await expect(service.update('door', empty)).resolves.toMatchObject({
      id: 'door',
      isActive: true,
      alt: { 'zh-TW': '門口' },
    });
    await expect(service.update('missing', empty)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('前台只回傳啟用的照片與公開欄位，替代文字缺該語言時退回預設語言', async () => {
    await service.update('patio', { isActive: false });
    try {
      expect(await service.findAllActive('en')).toEqual([
        {
          id: 'bar',
          imageUrl: 'bar.jpg',
          mediaType: 'image',
          mediaUrl: null,
          alt: 'Coffee bar',
        },
        {
          id: 'door',
          imageUrl: 'door.jpg',
          mediaType: 'image',
          mediaUrl: null,
          alt: '門口',
        },
      ]);
      expect((await service.findAllActive('ja'))[0].alt).toBe('吧台');
    } finally {
      await service.update('patio', { isActive: true });
    }
  });

  it('排序值與建立時間相同時，依 id 排出固定順序，分頁不重複也不漏', async () => {
    const pages = [];
    for (const offset of [0, 1, 2])
      pages.push(...(await photoIds({ limit: 1, offset, sortBy: 'isActive' })));
    expect(pages).toEqual(['bar', 'door', 'patio']);

    await client.exec('update store_photo set sort_order = 0');
    try {
      expect(await photoIds({})).toEqual(['bar', 'door', 'patio']);
      expect(
        (await service.findAllActive('zh-TW')).map(({ id }) => id),
      ).toEqual(['bar', 'door', 'patio']);
    } finally {
      await client.exec(
        `update store_photo set sort_order = case id when 'bar' then 0 when 'patio' then 1 else 2 end`,
      );
    }
  });
});

describe('StorePhotosService 圖片網址', () => {
  let client: PGlite;
  let service: StorePhotosService;
  const url = storedImageUrl('storePhoto');
  const leftover = 'data:image/jpeg;base64,/9j/4AAQ';

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new StorePhotosService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
    );
    await client.exec('truncate store_photo');
    await db.insert(storePhoto).values([
      { id: 'bar', image: url, alt: { 'zh-TW': '吧台' }, sortOrder: 0 },
      { id: 'door', image: leftover, alt: { 'zh-TW': '門口' }, sortOrder: 1 },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('前台與後台列表原樣回傳欄位，漏網的 data URL 不會讓列表失敗', async () => {
    expect(
      (await service.findAllActive('zh-TW')).map(({ imageUrl }) => imageUrl),
    ).toEqual([url, leftover]);

    const { data } = await service.findAll();
    expect(data.map(({ imageUrl }) => imageUrl)).toEqual([url, leftover]);
    expect(data[0]).not.toHaveProperty('image');
  });

  describe('影片與 3D 模型', () => {
    const image = storedImageUrl('storePhoto', 'preview');
    const video = {
      mediaType: 'video',
      mediaUrl: storedMediaUrl('video'),
    } as const;
    const model = {
      mediaType: 'model',
      mediaUrl: storedMediaUrl('model'),
    } as const;

    it('新增時存下檔案與預覽圖，前台與後台都回傳；沒帶時是圖片', async () => {
      const plain = await service.create({ image, alt: { 'zh-TW': '吧台' } });
      expect(plain).toMatchObject({ mediaType: 'image', mediaUrl: null });
      const created = await service.create({
        image,
        alt: { 'zh-TW': '吧台' },
        ...video,
      });

      expect(created).toMatchObject({ imageUrl: image, ...video });
      expect((await service.findAll()).data).toContainEqual(created);
      expect(await service.findAllActive('zh-TW')).toContainEqual(
        expect.objectContaining({ id: created.id, imageUrl: image, ...video }),
      );
    });

    it('只換預覽圖或其他欄位時保留影片，改回圖片時清掉網址', async () => {
      const { id } = await service.create({
        image,
        alt: { 'zh-TW': '吧台' },
        ...video,
      });

      expect(
        await service.update(id, {
          image: storedImageUrl('storePhoto', 'new'),
        }),
      ).toMatchObject(video);
      expect(await service.update(id, { isActive: false })).toMatchObject(
        video,
      );
      expect(await service.update(id, model)).toMatchObject(model);
      expect(
        await service.update(id, { image, mediaType: 'image' }),
      ).toMatchObject({ mediaType: 'image', mediaUrl: null });
    });

    it('類型與網址沒有成對時拒絕，資料不變', async () => {
      const { id } = await service.create({
        image,
        alt: { 'zh-TW': '吧台' },
        ...video,
      });

      for (const fields of [
        { mediaType: 'video' },
        { mediaType: 'video', mediaUrl: null },
        { mediaType: 'image', mediaUrl: video.mediaUrl },
        { mediaUrl: video.mediaUrl },
        { mediaUrl: null },
      ] as const) {
        const rejected = { response: { code: 'mediaUrlNotAllowed' } };
        await expect(
          service.create({ image, alt: { 'zh-TW': '吧台' }, ...fields }),
        ).rejects.toMatchObject(rejected);
        await expect(service.update(id, fields)).rejects.toMatchObject(
          rejected,
        );
      }
      expect(
        (await service.findAll()).data.find((row) => row.id === id),
      ).toMatchObject(video);
    });
  });
});
