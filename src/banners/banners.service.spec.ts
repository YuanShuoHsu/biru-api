import { BadRequestException } from '@nestjs/common';

import { PGlite } from '@electric-sql/pglite';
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
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { BannersService } from './banners.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('BannersService', () => {
  let client: PGlite;
  let service: BannersService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new BannersService(
      db as unknown as DrizzleDB,
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate banner');
  });

  it('前台只回傳啟用且在上下架時間內的橫幅', async () => {
    const now = Date.now();
    const at = (offset: number) => new Date(now + offset).toISOString();
    const ids = new Map<string, string>();
    for (const [label, fields] of [
      ['always', {}],
      ['running', { startsAt: at(-DAY_MS), endsAt: at(DAY_MS) }],
      ['scheduled', { startsAt: at(DAY_MS) }],
      ['ended', { endsAt: at(-DAY_MS) }],
      ['inactive', { isActive: false }],
    ] as const)
      ids.set(
        label,
        (
          await service.create({
            image: storedImageUrl('banner', label),
            ...fields,
          })
        ).id,
      );

    expect((await service.findAllActive('zh-TW')).map(({ id }) => id)).toEqual([
      ids.get('always'),
      ids.get('running'),
    ]);
  });

  it('列表與新增都回傳欄位存的圖片網址，不回 image', async () => {
    const image = storedImageUrl('banner');
    const created = await service.create({ image });

    expect((await service.findAllActive('zh-TW'))[0].imageUrl).toBe(
      created.imageUrl,
    );
    expect((await service.findAll()).data[0].imageUrl).toBe(created.imageUrl);
    expect(created.imageUrl).toBe(image);
    expect(created).not.toHaveProperty('image');
    expect((await service.findAll()).data[0]).not.toHaveProperty('image');
  });

  it('前台只回傳公開欄位，替代文字依語言取出，缺該語言時退回預設語言', async () => {
    const { id, imageUrl } = await service.create({
      image: storedImageUrl('banner', 'banner'),
      alt: { 'zh-TW': '秋季新品', en: 'Autumn specials' },
      url: '/order',
    });
    const { id: plainId } = await service.create({
      image: storedImageUrl('banner', 'plain'),
    });

    expect(await service.findAllActive('en')).toEqual([
      {
        id,
        imageUrl,
        mediaType: 'image',
        mediaUrl: null,
        alt: 'Autumn specials',
        url: '/order',
      },
      expect.objectContaining({ id: plainId, alt: '', url: null }),
    ]);
    expect((await service.findAllActive('ja'))[0].alt).toBe('秋季新品');
  });

  it('更新時可以設定與清除替代文字、連結與上下架時間', async () => {
    const { id } = await service.create({
      image: storedImageUrl('banner', 'banner'),
      alt: { 'zh-TW': '秋季新品' },
      url: '/order',
      startsAt: '2026-10-01T00:00:00Z',
      endsAt: '2026-11-01T00:00:00Z',
    });

    const cleared = await service.update(id, {
      alt: null,
      url: null,
      startsAt: null,
      endsAt: null,
    });
    expect(cleared).toMatchObject({
      alt: null,
      url: null,
      startsAt: null,
      endsAt: null,
    });

    const updated = await service.update(id, {
      endsAt: '2026-12-01T00:00:00Z',
    });
    expect(updated.endsAt).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(updated.startsAt).toBeNull();
  });

  it('建立時開始時間不早於結束時間，回 400 scheduleInvalid', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string) => `translated:${key}`,
    } as unknown as I18nContext);

    for (const endsAt of ['2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'])
      await expect(
        service.create({
          image: storedImageUrl('banner', 'banner'),
          startsAt: '2026-10-01T00:00:00Z',
          endsAt,
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'scheduleInvalid',
          message: 'translated:common.banners.scheduleInvalid',
        },
        status: 400,
      });
    expect((await service.findAll()).total).toBe(0);
    vi.restoreAllMocks();
  });

  it('同時更新兩個時間且順序相反時，回 400 scheduleInvalid', async () => {
    const { id } = await service.create({
      image: storedImageUrl('banner', 'banner'),
    });

    await expect(
      service.update(id, {
        startsAt: '2026-11-01T00:00:00Z',
        endsAt: '2026-10-01T00:00:00Z',
      }),
    ).rejects.toMatchObject({
      response: { code: 'scheduleInvalid' },
      status: 400,
    });
  });

  it('只更新其中一個時間時，仍與既有的時間比對先後', async () => {
    const { id } = await service.create({
      image: storedImageUrl('banner', 'banner'),
      startsAt: '2026-10-01T00:00:00Z',
    });

    await expect(
      service.update(id, { endsAt: '2026-09-01T00:00:00Z' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('找不到橫幅時回 404，帶代碼與翻譯後的訊息', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string) => `translated:${key}`,
    } as unknown as I18nContext);

    await expect(service.remove('missing')).rejects.toMatchObject({
      response: {
        code: 'bannerNotFound',
        message: 'translated:common.banners.bannerNotFound',
      },
      status: 404,
    });
    vi.restoreAllMocks();
  });

  it('更新不存在的橫幅並帶新圖片時回 404', async () => {
    await expect(
      service.update('missing', { image: storedImageUrl('banner') }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    'data:image/webp;base64,UklGRg==',
    'https://example.com/banner/0123456789abcdef.png',
    storedImageUrl('menu'),
    '',
  ])('新增與更新都拒絕不是上傳得到的圖片 %j', async (image) => {
    const { id } = await service.create({ image: storedImageUrl('banner') });
    const rejected = { response: { code: 'imageUrlNotAllowed' } };

    await expect(service.create({ image })).rejects.toMatchObject(rejected);
    await expect(service.update(id, { image })).rejects.toMatchObject(rejected);
    expect((await service.findAll()).data).toEqual([
      expect.objectContaining({ id, imageUrl: storedImageUrl('banner') }),
    ]);
  });

  it('空的更新不寫入，回傳現有資料；找不到時回 404', async () => {
    const { id, updatedAt } = await service.create({
      image: storedImageUrl('banner', 'banner'),
      url: '/order',
    });

    await expect(service.update(id, {})).resolves.toMatchObject({
      id,
      url: '/order',
      updatedAt,
    });
    await expect(service.update('missing', {})).rejects.toMatchObject({
      status: 404,
    });
  });

  it('排序值與建立時間相同時，依 id 排出固定順序，分頁不重複也不漏', async () => {
    await client.exec(
      `insert into banner (id, image) values ('c', 'c'), ('a', 'a'), ('b', 'b')`,
    );

    const pages = [];
    for (const offset of [0, 1, 2])
      pages.push(
        ...(await service.findAll({ limit: 1, offset, sortBy: 'isActive' }))
          .data,
      );

    expect(pages.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
    expect((await service.findAll()).data.map(({ id }) => id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect((await service.findAllActive('zh-TW')).map(({ id }) => id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('依狀態篩選、排序與快速搜尋，停用的橫幅沒有狀態、排在最後', async () => {
    const now = Date.now();
    const at = (offset: number) => new Date(now + offset).toISOString();
    const byStatus = new Map<string, string>();
    for (const [label, fields] of [
      ['ended', { endsAt: at(-DAY_MS) }],
      ['live', { startsAt: at(-DAY_MS), endsAt: at(DAY_MS) }],
      ['scheduled', { startsAt: at(DAY_MS) }],
      ['inactive', { isActive: false }],
      ['liveUntil', { endsAt: at(DAY_MS) }],
    ] as const)
      byStatus.set(
        label,
        (
          await service.create({
            image: storedImageUrl('banner', label),
            ...fields,
          })
        ).id,
      );
    const ids = async (query: Parameters<BannersService['findAll']>[0]) =>
      (await service.findAll(query)).data.map(({ id }) => id);
    const inOrder = (...labels: string[]) =>
      labels.map((label) => byStatus.get(label));

    expect(
      await ids({
        filterField: 'status',
        filterOperator: 'is',
        filterValue: 'live',
      }),
    ).toEqual(inOrder('live', 'liveUntil'));
    expect(
      await ids({
        filterField: 'status',
        filterOperator: 'isAnyOf',
        filterValue: 'scheduled,ended',
      }),
    ).toEqual(inOrder('ended', 'scheduled'));
    expect(await ids({ quickFilterEnums: ['status:scheduled'] })).toEqual(
      inOrder('scheduled'),
    );
    expect(await ids({ sortBy: 'status', sortDirection: 'asc' })).toEqual(
      inOrder('scheduled', 'live', 'liveUntil', 'ended', 'inactive'),
    );
    expect(await ids({ sortBy: 'status', sortDirection: 'desc' })).toEqual(
      inOrder('ended', 'live', 'liveUntil', 'scheduled', 'inactive'),
    );
  });

  it('快速搜尋、篩選與排序比對點擊連結，沒有連結的排在最後', async () => {
    await client.exec(`
      insert into banner (id, image, url, sort_order) values
        ('menu', 'menu', '/order', 0),
        ('news', 'news', 'https://example.com/news', 1),
        ('none', 'none', null, 2)
    `);
    const ids = async (query: Parameters<BannersService['findAll']>[0]) =>
      (await service.findAll(query)).data.map(({ id }) => id);

    expect(await ids({ quickFilterValue: '/ORDER' })).toEqual(['menu']);
    expect(
      await ids({
        filterField: 'url',
        filterOperator: 'contains',
        filterValue: 'example',
      }),
    ).toEqual(['news']);
    expect(
      await ids({ filterField: 'url', filterOperator: 'isEmpty' }),
    ).toEqual(['none']);
    expect(
      await ids({ filterField: 'url', filterOperator: 'isNotEmpty' }),
    ).toEqual(['menu', 'news']);
    expect(await ids({ sortBy: 'url', sortDirection: 'asc' })).toEqual([
      'menu',
      'news',
      'none',
    ]);
    expect(await ids({ sortBy: 'url', sortDirection: 'desc' })).toEqual([
      'news',
      'menu',
      'none',
    ]);
  });

  it('快速搜尋、篩選與排序以替代文字比對，快速搜尋也比對上下架時間', async () => {
    await client.exec(`
      insert into banner (id, image, alt, starts_at, ends_at, sort_order) values
        ('bar', 'bar', '{"en":"Coffee bar","zh-TW":"吧台"}', '2020-12-01 02:00:00', null, 0),
        ('patio', 'patio', '{"en":"Patio","zh-TW":"中庭"}', null, '2021-01-05 02:00:00', 1),
        ('door', 'door', '{"zh-TW":"門口"}', null, null, 2),
        ('blank', 'blank', null, null, null, 3)
    `);
    const ids = async (query: Parameters<BannersService['findAll']>[0]) =>
      (await service.findAll(query)).data.map(({ id }) => id);

    expect(await ids({ quickFilterValue: '中庭' })).toEqual(['patio']);
    expect(await ids({ quickFilterValue: 'zh' })).toEqual([]);
    expect(await ids({ quickFilterValue: '2020/12/01' })).toEqual(['bar']);
    expect(await ids({ quickFilterValue: '2021/01/05' })).toEqual(['patio']);
    expect(
      await ids({
        filterField: 'alt',
        filterOperator: 'equals',
        filterValue: '門口',
      }),
    ).toEqual(['door']);
    expect(
      await ids({ filterField: 'alt', filterOperator: 'isEmpty' }),
    ).toEqual(['blank']);
    expect(await ids({ sortBy: 'alt', sortDirection: 'asc' })).toEqual([
      'patio',
      'bar',
      'door',
      'blank',
    ]);
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as I18nContext);
    expect(await ids({ sortBy: 'alt', sortDirection: 'asc' })).toEqual([
      'bar',
      'patio',
      'door',
      'blank',
    ]);
    vi.restoreAllMocks();
  });

  describe('reorder', () => {
    const sortOrders = async () =>
      (
        await client.query<{ id: string; sort_order: number }>(
          'select id, sort_order from banner order by sort_order, created_at',
        )
      ).rows;

    it('刪除留下空號後調整第 2 頁，只在該頁原本的排序值之間互換', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 14; i++)
        ids.push(
          (await service.create({ image: storedImageUrl('banner', String(i)) }))
            .id,
        );
      await service.removeMany([ids[2], ids[5]]);
      const firstPage = (await sortOrders()).slice(0, 10);

      await service.reorder([ids[13], ids[12]]);

      const rows = await sortOrders();
      expect(rows.slice(0, 10)).toEqual(firstPage);
      expect(rows.slice(10)).toEqual([
        { id: ids[13], sort_order: 12 },
        { id: ids[12], sort_order: 13 },
      ]);
    });

    it('排序值重複時仍依新順序排成遞增', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++)
        ids.push(
          (await service.create({ image: storedImageUrl('banner', String(i)) }))
            .id,
        );
      await client.exec('update banner set sort_order = 4');

      await service.reorder([ids[2], ids[0], ids[1]]);

      expect(await sortOrders()).toEqual([
        { id: ids[2], sort_order: 4 },
        { id: ids[0], sort_order: 5 },
        { id: ids[1], sort_order: 6 },
      ]);
    });

    it('略過不存在的 id', async () => {
      const { id } = await service.create({
        image: storedImageUrl('banner', 'banner'),
      });

      await service.reorder([crypto.randomUUID(), id]);

      expect(await sortOrders()).toEqual([{ id, sort_order: 0 }]);
    });
  });

  describe('影片與 3D 模型', () => {
    const image = storedImageUrl('banner', 'preview');
    const video = {
      mediaType: 'video',
      mediaUrl: storedMediaUrl('video'),
    } as const;
    const model = {
      mediaType: 'model',
      mediaUrl: storedMediaUrl('model'),
    } as const;

    it('新增時存下檔案與預覽圖，前台與後台都回傳；沒帶時是圖片', async () => {
      const plain = await service.create({ image });
      expect(plain).toMatchObject({ mediaType: 'image', mediaUrl: null });
      const created = await service.create({ image, ...video });

      expect(created).toMatchObject({ imageUrl: image, ...video });
      expect((await service.findAll()).data).toContainEqual(created);
      expect(await service.findAllActive('zh-TW')).toContainEqual(
        expect.objectContaining({ id: created.id, imageUrl: image, ...video }),
      );
    });

    it('只換預覽圖或其他欄位時保留影片，改回圖片時清掉網址', async () => {
      const { id } = await service.create({ image, ...video });

      expect(
        await service.update(id, { image: storedImageUrl('banner', 'new') }),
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
      const { id } = await service.create({ image, ...video });

      for (const fields of [
        { mediaType: 'video' },
        { mediaType: 'video', mediaUrl: null },
        { mediaType: 'image', mediaUrl: video.mediaUrl },
        { mediaUrl: video.mediaUrl },
        { mediaUrl: null },
      ] as const) {
        const rejected = { response: { code: 'mediaUrlNotAllowed' } };
        await expect(
          service.create({ image, ...fields }),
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
