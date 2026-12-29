import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  type _Error,
  type _Object,
} from '@aws-sdk/client-s3';
import { PGlite } from '@electric-sql/pglite';
import { inArray, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { ImageOrphansService } from './image-orphans.service.js';
import { ImageStorageService } from './image-storage.service.js';
import { MediaStorageService } from './media-storage.service.js';

const S3_ENV: Record<string, string> = {
  S3_ENDPOINT: 'https://project.storage.supabase.co/storage/v1/s3',
  S3_REGION: 'ap-northeast-1',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  S3_BUCKET: 'biru-images',
  S3_PUBLIC_URL: 'https://images.example.com/storage/v1/object/public/biru',
};
const PUBLIC_URL = S3_ENV.S3_PUBLIC_URL;

const PAGE_SIZE = 2;
const OLD = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
const RECENT = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);

const storageWith = (env: Record<string, string>) =>
  new ImageStorageService({
    getOrThrow: (key: string) => env[key],
  } as unknown as ConfigService);

const mediaStorageWith = (env: Record<string, string>) =>
  new MediaStorageService({
    getOrThrow: (key: string) => env[key],
  } as unknown as ConfigService);

describe('ImageOrphansService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let objects: Record<string, _Object[]>;
  let send: ReturnType<typeof vi.spyOn>;
  let beforeList: (prefix: string) => Promise<void>;
  let deleteErrors: (keys: string[]) => _Error[];

  const commands = () =>
    (send.mock.calls as [unknown][]).map(([command]) => command);
  const listCalls = () =>
    commands().filter(
      (command): command is ListObjectsV2Command =>
        command instanceof ListObjectsV2Command,
    );
  const deleteCalls = () =>
    commands().filter(
      (command): command is DeleteObjectsCommand =>
        command instanceof DeleteObjectsCommand,
    );
  const deletedKeys = () =>
    deleteCalls().flatMap(
      ({ input }) => input.Delete?.Objects?.map(({ Key }) => Key) ?? [],
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    await db.insert(schema.banner).values([
      { id: 'banner-1', image: `${PUBLIC_URL}/banner/referenced.png` },
      { id: 'banner-2', image: 'data:image/png;base64,iVBORw0KGgo=' },
      {
        id: 'banner-3',
        image: 'https://cdn.example.com/banner/other-host.png',
      },
    ]);
    await db.insert(schema.deletedRecord).values([
      {
        batchId: 1,
        tableName: 'catalog_item',
        recordId: 'item-1',
        data: { id: 'item-1', image: `${PUBLIC_URL}/menuItem/deleted.png` },
      },
      {
        batchId: 2,
        tableName: 'order',
        recordId: 'order-1',
        data: {
          id: 'order-1',
          image: `${PUBLIC_URL}/menuItem/not-image-table.png`,
        },
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    objects = {
      'banner/': [
        { Key: 'banner/referenced.png', LastModified: OLD },
        { Key: 'banner/other-host.png', LastModified: OLD },
        { Key: 'banner/orphan.png', LastModified: OLD },
        { Key: 'banner/recent.png', LastModified: RECENT },
      ],
      'menuItem/': [
        { Key: 'menuItem/deleted.png', LastModified: OLD },
        { Key: 'menuItem/not-image-table.png', LastModified: OLD },
        { Key: 'menuItem/orphan.png', LastModified: OLD },
      ],
    };
    beforeList = () => Promise.resolve();
    deleteErrors = () => [];
    send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockImplementation(async (command: unknown) => {
        if (command instanceof ListObjectsV2Command) {
          const {
            Bucket,
            Prefix = `${Bucket}:`,
            ContinuationToken,
          } = command.input;
          await beforeList(Prefix);
          const start = Number(ContinuationToken ?? 0);
          const all = objects[Prefix] ?? [];
          const next = start + PAGE_SIZE;
          return {
            Contents: all.slice(start, next),
            NextContinuationToken: next < all.length ? String(next) : undefined,
          };
        }
        if (command instanceof DeleteObjectsCommand) {
          const keys =
            command.input.Delete?.Objects?.flatMap(({ Key }) =>
              Key ? [Key] : [],
            ) ?? [];
          return { Errors: deleteErrors(keys) };
        }
        throw new Error('unexpected command');
      });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const createService = (env: Record<string, string> = S3_ENV) =>
    new ImageOrphansService(db, storageWith(env), mediaStorageWith(env));

  const kindOf = (
    result: Awaited<ReturnType<ImageOrphansService['sweep']>>,
    kind: string,
  ) => result.kinds.find((entry) => entry.kind === kind);

  it('dry-run 只回報不被參照且超過寬限期的物件，不呼叫刪除', async () => {
    const result = await createService().sweep(false);

    expect(result.applied).toBe(false);
    expect(kindOf(result, 'banner')).toEqual({
      kind: 'banner',
      scanned: 4,
      count: 1,
      keys: ['banner/orphan.png'],
    });
    expect(kindOf(result, 'menuItem')).toEqual({
      kind: 'menuItem',
      scanned: 3,
      count: 2,
      keys: ['menuItem/not-image-table.png', 'menuItem/orphan.png'],
    });
    expect(deleteCalls()).toHaveLength(0);
  });

  it('其他網域的圖片網址仍以路徑末段的 key 視為參照', async () => {
    const result = await createService().sweep(false);

    expect(kindOf(result, 'banner')?.keys).not.toContain(
      'banner/other-host.png',
    );
  });

  it('不在圖片資料表的 deleted_record 不算參照', async () => {
    const result = await createService().sweep(false);

    expect(kindOf(result, 'menuItem')?.keys).toContain(
      'menuItem/not-image-table.png',
    );
  });

  it('7 天內才被換下的舊圖不刪；超過 7 天、不屬於圖片種類、data URL 或只有新圖的異動不算參照', async () => {
    const audit = (
      id: string,
      resource: 'catalogModifier' | 'coupon',
      image: { before: string | null; after: string | null },
      createdAt: SQL,
    ) => ({
      id,
      actorName: 'Admin',
      actorEmail: 'admin@example.com',
      resource,
      resourceId: `${resource}-1`,
      action: 'update' as const,
      changes: { image },
      createdAt,
    });
    const sixDaysAgo = sql`now() - interval '6 days'`;
    const eightDaysAgo = sql`now() - interval '8 days'`;
    const rows = [
      audit(
        'audit-1',
        'catalogModifier',
        {
          before: `${PUBLIC_URL}/catalogModifier/replaced-recently.png`,
          after: null,
        },
        sixDaysAgo,
      ),
      audit(
        'audit-2',
        'catalogModifier',
        {
          before: `${PUBLIC_URL}/catalogModifier/replaced-long-ago.png`,
          after: null,
        },
        eightDaysAgo,
      ),
      audit(
        'audit-3',
        'coupon',
        {
          before: `${PUBLIC_URL}/catalogModifier/other-resource.png`,
          after: null,
        },
        sixDaysAgo,
      ),
      audit(
        'audit-4',
        'catalogModifier',
        {
          before: 'data:image/png;base64,iVBO/catalogModifier/dataurl',
          after: null,
        },
        sixDaysAgo,
      ),
      audit(
        'audit-5',
        'catalogModifier',
        { before: null, after: `${PUBLIC_URL}/catalogModifier/after-only.png` },
        sixDaysAgo,
      ),
    ];
    objects['catalogModifier/'] = [
      { Key: 'catalogModifier/replaced-recently.png', LastModified: OLD },
      { Key: 'catalogModifier/replaced-long-ago.png', LastModified: OLD },
      { Key: 'catalogModifier/other-resource.png', LastModified: OLD },
      { Key: 'catalogModifier/dataurl', LastModified: OLD },
      { Key: 'catalogModifier/after-only.png', LastModified: OLD },
    ];

    await db.insert(schema.auditLog).values(rows);
    try {
      const result = await createService().sweep(false);

      expect(kindOf(result, 'catalogModifier')?.keys).toEqual([
        'catalogModifier/replaced-long-ago.png',
        'catalogModifier/other-resource.png',
        'catalogModifier/dataurl',
        'catalogModifier/after-only.png',
      ]);
    } finally {
      await db.delete(schema.auditLog).where(
        inArray(
          schema.auditLog.id,
          rows.map(({ id }) => id),
        ),
      );
    }
  });

  it('只列出各圖片種類的 prefix，並依 continuation token 讀完每一頁', async () => {
    await createService().sweep(false);

    expect(
      listCalls().map(({ input }) => input.Prefix ?? input.Bucket),
    ).toEqual([
      'menu/',
      'banner/',
      'banner/',
      'storePhoto/',
      'catalogSection/',
      'catalogItem/',
      'catalogModifier/',
      'catalogMedia/',
      'ingredient/',
      'menuSection/',
      'menuItem/',
      'menuItem/',
      'modifier/',
      'user/',
      'organization/',
      'biru-videos',
      'biru-models',
    ]);
    expect(
      listCalls()
        .filter(({ input }) => input.Prefix === 'banner/')
        .map(({ input }) => input.ContinuationToken),
    ).toEqual([undefined, '2']);
  });

  it('目錄品項沿用舊前綴的圖片不會被刪', async () => {
    await db.insert(schema.catalogItem).values({
      id: 'catalog-latte',
      name: { 'zh-TW': '拿鐵' },
      image: `${PUBLIC_URL}/menuItem/copied.png`,
    });
    objects['menuItem/'].push({
      Key: 'menuItem/copied.png',
      LastModified: OLD,
    });

    await createService().sweep(true);

    expect(deletedKeys()).not.toContain('menuItem/copied.png');
  });

  it('品項媒體以欄位、已刪除的列與 7 天內從品項或選項換下的圖為參照', async () => {
    await db.insert(schema.catalogItem).values({
      id: 'media-item',
      name: { 'zh-TW': '拿鐵' },
      image: `${PUBLIC_URL}/catalogItem/cover.webp`,
    });
    await db.insert(schema.catalogMedia).values(
      ['current', 'deleted'].map((id) => ({
        id: `media-${id}`,
        catalogItemId: 'media-item',
        image: `${PUBLIC_URL}/catalogMedia/${id}.webp`,
      })),
    );
    await db
      .delete(schema.catalogMedia)
      .where(sql`${schema.catalogMedia.id} = 'media-deleted'`);
    await db.insert(schema.auditLog).values(
      (['catalogItem', 'catalogModifier'] as const).map((resource) => ({
        id: `audit-media-${resource}`,
        actorName: 'Admin',
        actorEmail: 'admin@example.com',
        resource,
        resourceId: 'media-item',
        action: 'update' as const,
        changes: {
          image: {
            before: `${PUBLIC_URL}/catalogMedia/${resource}.webp`,
            after: null,
          },
        },
        createdAt: sql`now() - interval '6 days'`,
      })),
    );
    objects['catalogMedia/'] = [
      'current',
      'deleted',
      'catalogItem',
      'catalogModifier',
      'orphan',
    ].map((key) => ({ Key: `catalogMedia/${key}.webp`, LastModified: OLD }));

    try {
      const result = await createService().sweep(false);

      expect(kindOf(result, 'catalogMedia')?.keys).toEqual([
        'catalogMedia/orphan.webp',
      ]);
    } finally {
      await db.delete(schema.auditLog);
      await db
        .delete(schema.catalogItem)
        .where(sql`${schema.catalogItem.id} = 'media-item'`);
    }
  });

  it('門市 logo 以欄位、已刪除的列與 7 天內換下的舊圖為參照，不合法的網址略過', async () => {
    await db.insert(schema.organization).values({
      id: 'org-1',
      name: 'Biru',
      slug: 'biru',
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '大安區',
      addressRegion: '臺北市',
      streetAddress: '復興南路一段 1 號',
      logo: `${PUBLIC_URL}/organization/current.webp`,
    });
    await db.insert(schema.deletedRecord).values({
      batchId: 3,
      tableName: 'organization',
      recordId: 'org-2',
      data: { id: 'org-2', logo: `${PUBLIC_URL}/organization/deleted.webp` },
    });
    const rows = [
      {
        id: 'audit-org-1',
        before: `${PUBLIC_URL}/organization/replaced.webp`,
      },
      { id: 'audit-org-2', before: 'https://[invalid' },
    ].map(({ id, before }) => ({
      id,
      actorName: 'Admin',
      actorEmail: 'admin@example.com',
      resource: 'organization' as const,
      resourceId: 'org-1',
      action: 'update' as const,
      changes: {
        logo: { before, after: `${PUBLIC_URL}/organization/current.webp` },
      },
      createdAt: sql`now() - interval '6 days'`,
    }));
    await db.insert(schema.auditLog).values(rows);
    objects['organization/'] = [
      { Key: 'organization/current.webp', LastModified: OLD },
      { Key: 'organization/deleted.webp', LastModified: OLD },
      { Key: 'organization/replaced.webp', LastModified: OLD },
      { Key: 'organization/orphan.webp', LastModified: OLD },
    ];

    try {
      const result = await createService().sweep(false);

      expect(kindOf(result, 'organization')?.keys).toEqual([
        'organization/orphan.webp',
      ]);
    } finally {
      await db.delete(schema.auditLog).where(
        inArray(
          schema.auditLog.id,
          rows.map(({ id }) => id),
        ),
      );
      await db
        .delete(schema.deletedRecord)
        .where(sql`${schema.deletedRecord.batchId} = 3`);
      await db
        .delete(schema.organization)
        .where(sql`${schema.organization.id} = 'org-1'`);
    }
  });

  it('會員頭像以欄位與 7 天內換下的舊圖為參照', async () => {
    await db.insert(schema.user).values({
      id: 'user-1',
      name: 'Member',
      firstName: 'Member',
      email: 'member@example.com',
      image: `${PUBLIC_URL}/user/current.webp`,
    });
    await db.insert(schema.auditLog).values({
      id: 'audit-user-1',
      actorName: 'Member',
      actorEmail: 'member@example.com',
      resource: 'user',
      resourceId: 'user-1',
      action: 'update',
      changes: {
        image: {
          before: `${PUBLIC_URL}/user/replaced.webp`,
          after: `${PUBLIC_URL}/user/current.webp`,
        },
      },
      createdAt: sql`now() - interval '6 days'`,
    });
    objects['user/'] = [
      { Key: 'user/current.webp', LastModified: OLD },
      { Key: 'user/replaced.webp', LastModified: OLD },
      { Key: 'user/orphan.webp', LastModified: OLD },
    ];

    try {
      const result = await createService().sweep(false);

      expect(kindOf(result, 'user')?.keys).toEqual(['user/orphan.webp']);
    } finally {
      await db
        .delete(schema.auditLog)
        .where(sql`${schema.auditLog.id} = 'audit-user-1'`);
      await db.delete(schema.user).where(sql`${schema.user.id} = 'user-1'`);
    }
  });

  it('其他 prefix 的物件不會被刪', async () => {
    objects['avatar/'] = [{ Key: 'avatar/orphan.png', LastModified: OLD }];

    const result = await createService().sweep(true);

    expect(deletedKeys()).not.toContain('avatar/orphan.png');
    expect(result.kinds.flatMap(({ keys }) => keys)).not.toContain(
      'avatar/orphan.png',
    );
  });

  it('列出物件之後才寫入的參照不會被刪', async () => {
    objects['banner/'].push({
      Key: 'banner/reuploaded.png',
      LastModified: OLD,
    });
    beforeList = async (prefix) => {
      if (prefix !== 'storePhoto/') return;
      await db
        .insert(schema.banner)
        .values({
          id: 'banner-4',
          image: `${PUBLIC_URL}/banner/reuploaded.png`,
        })
        .onConflictDoNothing();
    };

    const result = await createService().sweep(true);

    expect(deletedKeys()).not.toContain('banner/reuploaded.png');
    expect(kindOf(result, 'banner')?.keys).toEqual(['banner/orphan.png']);
  });

  it('apply 時刪除孤兒物件並回報已刪除的 key', async () => {
    const result = await createService().sweep(true);

    expect(result.applied).toBe(true);
    expect(deleteCalls().map(({ input }) => input.Bucket)).toEqual([
      'biru-images',
    ]);
    expect(deletedKeys()).toEqual([
      'banner/orphan.png',
      'menuItem/not-image-table.png',
      'menuItem/orphan.png',
    ]);
    expect(result.kinds.flatMap(({ keys }) => keys)).toEqual(deletedKeys());
  });

  it('apply 時把每個圖片種類刪除的 key 寫進 log，刪除失敗的 key 不列入', async () => {
    deleteErrors = (keys) =>
      keys.includes('banner/orphan.png')
        ? [{ Key: 'banner/orphan.png', Code: 'AccessDenied' }]
        : [];
    const logged = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const warned = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await createService().sweep(true);

    expect(logged.mock.calls.map(([message]) => message)).toEqual([
      expect.stringContaining('已刪除 2 個孤兒檔案'),
      'menuItem：menuItem/not-image-table.png, menuItem/orphan.png',
    ]);
    logged.mockRestore();
    warned.mockRestore();
  });

  it('apply 時每批最多刪除 1000 個', async () => {
    objects['storePhoto/'] = Array.from({ length: 2500 }, (_, i) => ({
      Key: `storePhoto/${i}.png`,
      LastModified: OLD,
    }));

    const result = await createService().sweep(true);

    expect(
      deleteCalls().map(({ input }) => input.Delete?.Objects?.length),
    ).toEqual([1000, 1000, 503]);
    expect(kindOf(result, 'storePhoto')?.count).toBe(2500);
  });

  it('刪除失敗的 key 不算在已刪除的清單內', async () => {
    objects['storePhoto/'] = Array.from({ length: 1500 }, (_, i) => ({
      Key: `storePhoto/${i}.png`,
      LastModified: OLD,
    }));
    deleteErrors = (keys) =>
      keys.includes('storePhoto/1200.png')
        ? [{ Key: 'storePhoto/1200.png', Code: 'AccessDenied' }]
        : [];

    const result = await createService().sweep(true);

    expect(deleteCalls()).toHaveLength(2);
    const storePhoto = kindOf(result, 'storePhoto');
    expect(storePhoto?.count).toBe(1499);
    expect(storePhoto?.keys).not.toContain('storePhoto/1200.png');
    expect(kindOf(result, 'banner')?.keys).toEqual(['banner/orphan.png']);
  });

  it('影片和 3D 模型以欄位、已刪除的列與 7 天內換下的檔案為參照，從各自的 bucket 刪除', async () => {
    const urlOf = (id: string) =>
      PUBLIC_URL.replace(/[^/]+$/, `biru-videos/${id}.mp4`);
    await db.insert(schema.catalogItem).values({
      id: 'video-item',
      name: { 'zh-TW': '拿鐵' },
      image: `${PUBLIC_URL}/catalogItem/cover.webp`,
    });
    await db.insert(schema.catalogMedia).values(
      ['current', 'deleted'].map((id) => ({
        id: `video-${id}`,
        catalogItemId: 'video-item',
        type: 'video' as const,
        image: `${PUBLIC_URL}/catalogMedia/${id}.webp`,
        url: urlOf(id),
      })),
    );
    await db
      .delete(schema.catalogMedia)
      .where(sql`${schema.catalogMedia.id} = 'video-deleted'`);
    await db.insert(schema.auditLog).values(
      [6, 8].map((days) => ({
        id: `audit-video-${days}`,
        actorName: 'Admin',
        actorEmail: 'admin@example.com',
        resource: 'catalogItem' as const,
        resourceId: 'video-item',
        action: 'update' as const,
        changes: { url: { before: urlOf(`replaced-${days}`), after: null } },
        createdAt: sql`now() - make_interval(days => ${days})`,
      })),
    );
    objects['biru-videos:'] = [
      'current',
      'deleted',
      'replaced-6',
      'replaced-8',
      'orphan',
    ].map((id) => ({ Key: `${id}.mp4`, LastModified: OLD }));
    objects['biru-models:'] = [
      { Key: 'orphan.glb', LastModified: OLD },
      { Key: 'recent.glb', LastModified: RECENT },
    ];

    try {
      const result = await createService().sweep(true);

      expect(kindOf(result, 'video')).toEqual({
        kind: 'video',
        scanned: 5,
        count: 2,
        keys: ['biru-videos/replaced-8.mp4', 'biru-videos/orphan.mp4'],
      });
      expect(kindOf(result, 'model')?.keys).toEqual(['biru-models/orphan.glb']);
      expect(
        deleteCalls()
          .filter(({ input }) => input.Bucket !== S3_ENV.S3_BUCKET)
          .map(({ input }) => [
            input.Bucket,
            input.Delete?.Objects?.map(({ Key }) => Key),
          ]),
      ).toEqual([
        ['biru-videos', ['replaced-8.mp4', 'orphan.mp4']],
        ['biru-models', ['orphan.glb']],
      ]);
    } finally {
      await db.delete(schema.auditLog);
      await db
        .delete(schema.catalogItem)
        .where(sql`${schema.catalogItem.id} = 'video-item'`);
    }
  });

  it.each([
    { table: schema.banner, resource: 'banner' as const },
    { table: schema.storePhoto, resource: 'storePhoto' as const },
  ])(
    '$resource 的影片以欄位、已刪除的列與 7 天內換下的檔案為參照',
    async ({ table, resource }) => {
      const urlOf = (id: string) =>
        PUBLIC_URL.replace(/[^/]+$/, `biru-videos/${id}.mp4`);
      await db.insert(table).values(
        ['current', 'deleted'].map((id) => ({
          id: `media-${id}`,
          alt: { 'zh-TW': '門市' },
          image: `${PUBLIC_URL}/${resource}/${id}.webp`,
          mediaType: 'video' as const,
          mediaUrl: urlOf(id),
        })),
      );
      await db.delete(table).where(sql`${table.id} = 'media-deleted'`);
      await db.insert(schema.auditLog).values(
        [6, 8].map((days) => ({
          id: `audit-media-${days}`,
          actorName: 'Admin',
          actorEmail: 'admin@example.com',
          resource,
          resourceId: 'media-current',
          action: 'update' as const,
          changes: {
            mediaUrl: { before: urlOf(`replaced-${days}`), after: null },
          },
          createdAt: sql`now() - make_interval(days => ${days})`,
        })),
      );
      objects['biru-videos:'] = [
        'current',
        'deleted',
        'replaced-6',
        'replaced-8',
        'orphan',
      ].map((id) => ({ Key: `${id}.mp4`, LastModified: OLD }));

      try {
        expect(
          kindOf(await createService().sweep(false), 'video')?.keys,
        ).toEqual(['biru-videos/replaced-8.mp4', 'biru-videos/orphan.mp4']);
      } finally {
        await db.delete(schema.auditLog);
        await db.delete(table).where(sql`${table.id} = 'media-current'`);
        await db.delete(schema.deletedRecord);
      }
    },
  );

  it('影片的 bucket 讀不到時照樣清理圖片', async () => {
    const warned = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    beforeList = (prefix) =>
      prefix.startsWith('biru-')
        ? Promise.reject(new Error('NoSuchBucket'))
        : Promise.resolve();

    const result = await createService().sweep(true);

    expect(kindOf(result, 'banner')?.count).toBe(1);
    expect(kindOf(result, 'video')).toMatchObject({ scanned: 0, count: 0 });
    expect(warned).toHaveBeenCalledTimes(2);
    warned.mockRestore();
  });

  it('某一批刪除時拋出例外，之前刪掉的批次仍回報，該批計為刪除失敗', async () => {
    objects['storePhoto/'] = Array.from({ length: 1500 }, (_, i) => ({
      Key: `storePhoto/${i}.png`,
      LastModified: OLD,
    }));
    deleteErrors = (keys) => {
      if (keys.includes('storePhoto/1200.png')) throw new Error('network');
      return [];
    };
    const warned = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const result = await createService().sweep(true);

    const storePhoto = kindOf(result, 'storePhoto');
    expect(storePhoto?.keys).toContain('storePhoto/0.png');
    expect(storePhoto?.keys).not.toContain('storePhoto/1200.png');
    expect(result.kinds.flatMap(({ keys }) => keys)).toHaveLength(1000);
    expect(warned).toHaveBeenCalledWith(
      expect.stringContaining('storePhoto/1200.png (Error)'),
    );
    warned.mockRestore();
  });

  it('http 的 S3_PUBLIC_URL（本機儲存空間）：欄位、deleted_record 與異動紀錄的參照都不刪', async () => {
    const httpUrl = 'http://127.0.0.1:54321/storage/v1/object/public/biru';
    const httpService = new ImageOrphansService(
      db,
      storageWith({ ...S3_ENV, S3_PUBLIC_URL: httpUrl }),
      mediaStorageWith(S3_ENV),
    );
    await db.insert(schema.storePhoto).values({
      id: 'http-photo',
      alt: {},
      image: `${httpUrl}/storePhoto/column.png`,
    });
    await db.insert(schema.deletedRecord).values({
      batchId: 9,
      tableName: 'store_photo',
      recordId: 'http-deleted',
      data: { id: 'http-deleted', image: `${httpUrl}/storePhoto/deleted.png` },
    });
    await db.insert(schema.auditLog).values({
      id: 'http-audit',
      actorName: 'admin',
      actorEmail: 'admin@example.com',
      action: 'update',
      resource: 'storePhoto',
      resourceId: 'http-photo',
      changes: {
        image: { before: `${httpUrl}/storePhoto/replaced.png`, after: null },
      },
    });
    objects = {
      'storePhoto/': ['column', 'deleted', 'replaced', 'orphan'].map(
        (name) => ({ Key: `storePhoto/${name}.png`, LastModified: OLD }),
      ),
    };

    await httpService.sweep(true);

    expect(deletedKeys()).toEqual(['storePhoto/orphan.png']);
  });
});
