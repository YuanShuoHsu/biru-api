import { Inject, Injectable, Logger } from '@nestjs/common';

import type { _Error, _Object } from '@aws-sdk/client-s3';
import {
  and,
  eq,
  getTableName,
  gte,
  inArray,
  isNotNull,
  sql,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { auditLog, type AuditResource } from '../db/schema/audit.js';
import { banner } from '../db/schema/banners.js';
import {
  catalogItem,
  catalogMedia,
  catalogModifier,
  catalogSection,
} from '../db/schema/catalog.js';
import { deletedRecord } from '../db/schema/deleted-records.js';
import { ingredient } from '../db/schema/inventory.js';
import { menu } from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import { storePhoto } from '../db/schema/store-photos.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { ImageOrphanSweepResponseDto } from './dto/image-orphan-sweep.dto.js';
import { ImageStorageService } from './image-storage.service.js';
import { MediaStorageService } from './media-storage.service.js';
import {
  MEDIA_FILE_TYPES,
  MEDIA_FILES,
  type MediaFileType,
} from './media-file.js';
import {
  IMAGE_KINDS,
  SWEPT_IMAGE_KINDS,
  type ImageKind,
  type RetiredImageKind,
  type SweptImageKind,
} from './image-url.js';

const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

export const IMAGE_TABLES = {
  menu,
  banner,
  storePhoto,
  catalogSection,
  catalogItem,
  catalogModifier,
  catalogMedia,
  ingredient,
} satisfies Record<ImageKind, unknown>;

export const SWEPT_IMAGE_COLUMNS: {
  kind: Exclude<SweptImageKind, RetiredImageKind>;
  column: AnyPgColumn;
}[] = [
  ...IMAGE_KINDS.map((kind) => ({ kind, column: IMAGE_TABLES[kind].image })),
  { kind: 'user', column: user.image },
  { kind: 'organization', column: organization.logo },
];

// 媒體的異動記在品項與客製選項上，欄位同名，由它們的條件涵蓋；audit_resource 沒有 catalogMedia 這個值
const AUDITED_IMAGE_COLUMNS = SWEPT_IMAGE_COLUMNS.flatMap(({ kind, column }) =>
  kind === 'catalogMedia' ? [] : [{ kind, column }],
);

const MEDIA_FILE_COLUMNS: {
  column: AnyPgColumn;
  auditField: string;
  auditResources: AuditResource[];
}[] = [
  {
    column: catalogMedia.url,
    auditField: 'url',
    auditResources: ['catalogItem', 'catalogModifier'],
  },
  {
    column: banner.mediaUrl,
    auditField: 'mediaUrl',
    auditResources: ['banner'],
  },
  {
    column: storePhoto.mediaUrl,
    auditField: 'mediaUrl',
    auditResources: ['storePhoto'],
  },
];

const isMediaFileType = (
  kind: SweptImageKind | MediaFileType,
): kind is MediaFileType =>
  (MEDIA_FILE_TYPES as readonly string[]).includes(kind);

// 圖片的 key 是 <kind>/<檔名>；影片和模型的 bucket 沒有分層，以 <bucket>/<檔名> 表示，兩者都剛好是網址的最後兩段
const keyOf = (url: string) =>
  URL.canParse(url)
    ? [new URL(url).pathname.split('/').slice(-2).join('/')]
    : [];

@Injectable()
export class ImageOrphansService {
  private readonly logger = new Logger(ImageOrphansService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly imageStorageService: ImageStorageService,
    private readonly mediaStorageService: MediaStorageService,
  ) {}

  async sweep(apply: boolean): Promise<ImageOrphanSweepResponseDto> {
    const listings: {
      kind: SweptImageKind | MediaFileType;
      objects: _Object[];
    }[] = [];
    for (const kind of SWEPT_IMAGE_KINDS) {
      const objects = await this.imageStorageService.list(`${kind}/`);
      listings.push({ kind, objects });
    }
    for (const kind of MEDIA_FILE_TYPES)
      listings.push({ kind, objects: await this.listMediaFiles(kind) });

    // 參照必須在列出物件之後才查：同內容重新上傳會覆寫同一個 key，先查參照會把剛寫入的參照漏掉
    const cutoff = new Date(Date.now() - GRACE_PERIOD_MS);
    const referenced = await this.referencedKeys(cutoff);
    const orphans = listings.map(({ kind, objects }) => ({
      kind,
      scanned: objects.length,
      keys: objects.flatMap(({ Key, LastModified }) =>
        Key &&
        !referenced.has(Key) &&
        LastModified &&
        LastModified.getTime() < cutoff.getTime()
          ? [Key]
          : [],
      ),
    }));

    const errors = apply
      ? [
          ...(await this.imageStorageService.delete(
            orphans.flatMap(({ kind, keys }) =>
              isMediaFileType(kind) ? [] : keys,
            ),
          )),
          ...(await this.deleteMediaFiles(orphans)),
        ]
      : [];
    if (errors.length > 0) {
      this.logger.warn(
        `刪除 ${errors.length} 個孤兒檔案失敗：${errors.map(({ Key, Code }) => `${Key} (${Code})`).join(', ')}`,
      );
    }

    const failed = new Set(errors.map(({ Key }) => Key));
    const kinds = orphans.map(({ kind, scanned, keys }) => {
      const remaining = keys.filter((key) => !failed.has(key));
      return { kind, scanned, count: remaining.length, keys: remaining };
    });

    this.logger.log(
      `${apply ? '已刪除' : '找到'} ${kinds.reduce((sum, { count }) => sum + count, 0)} 個孤兒檔案（${kinds.map(({ kind, count }) => `${kind} ${count}`).join('、')}）`,
    );
    for (const { kind, keys } of kinds) {
      if (keys.length) this.logger.log(`${kind}：${keys.join(', ')}`);
    }

    return { applied: apply, kinds };
  }

  // 影片和模型的 bucket 還沒建或暫時讀不到時，圖片照樣要清
  private async listMediaFiles(type: MediaFileType): Promise<_Object[]> {
    const { bucket } = MEDIA_FILES[type];
    try {
      return (await this.mediaStorageService.list(type)).map((object) => ({
        ...object,
        Key: object.Key && `${bucket}/${object.Key}`,
      }));
    } catch (error) {
      this.logger.warn(`讀取 ${bucket} 失敗，這次不清理`, error);

      return [];
    }
  }

  private async deleteMediaFiles(
    orphans: { kind: SweptImageKind | MediaFileType; keys: string[] }[],
  ): Promise<_Error[]> {
    const errors: _Error[] = [];
    for (const { kind, keys } of orphans) {
      if (!isMediaFileType(kind)) continue;

      const { bucket } = MEDIA_FILES[kind];
      const failed = await this.mediaStorageService.delete(
        kind,
        keys.map((key) => key.slice(bucket.length + 1)),
      );
      errors.push(
        ...failed.map(({ Key, ...error }) => ({
          ...error,
          Key: `${bucket}/${Key}`,
        })),
      );
    }

    return errors;
  }

  private async referencedKeys(replacedSince: Date) {
    const deletedImage = sql<string>`case ${sql.join(
      SWEPT_IMAGE_COLUMNS.map(
        ({ column }) =>
          sql`when ${deletedRecord.tableName} = ${getTableName(column.table)} then ${deletedRecord.data}->>${column.name}`,
      ),
      sql` `,
    )} end`;
    const replacedImage = sql<string>`case ${sql.join(
      AUDITED_IMAGE_COLUMNS.map(
        ({ kind, column }) =>
          sql`when ${auditLog.resource} = ${kind} then ${auditLog.changes}->${column.name}->>'before'`,
      ),
      sql` `,
    )} end`;

    const urls = await Promise.all([
      ...SWEPT_IMAGE_COLUMNS.map(({ column }) =>
        this.db
          .select({ image: sql<string>`${column}` })
          .from(column.table)
          .where(sql`${column} ~ '^https?://'`),
      ),
      this.db
        .select({ image: deletedImage })
        .from(deletedRecord)
        .where(
          and(
            inArray(
              deletedRecord.tableName,
              SWEPT_IMAGE_COLUMNS.map(({ column }) =>
                getTableName(column.table),
              ),
            ),
            sql`${deletedImage} ~ '^https?://'`,
          ),
        ),
      this.db
        .select({ image: replacedImage })
        .from(auditLog)
        .where(
          and(
            gte(auditLog.createdAt, replacedSince),
            inArray(
              auditLog.resource,
              AUDITED_IMAGE_COLUMNS.map(({ kind }) => kind),
            ),
            sql`${replacedImage} ~ '^https?://'`,
          ),
        ),
      ...MEDIA_FILE_COLUMNS.flatMap(
        ({ column, auditField, auditResources }) => [
          this.db
            .select({ image: sql<string>`${column}` })
            .from(column.table)
            .where(isNotNull(column)),
          this.db
            .select({
              image: sql<string>`${deletedRecord.data}->>${column.name}`,
            })
            .from(deletedRecord)
            .where(eq(deletedRecord.tableName, getTableName(column.table))),
          this.db
            .select({
              image: sql<string>`${auditLog.changes}->${auditField}->>'before'`,
            })
            .from(auditLog)
            .where(
              and(
                gte(auditLog.createdAt, replacedSince),
                inArray(auditLog.resource, auditResources),
              ),
            ),
        ],
      ),
    ]);

    return new Set(
      urls.flat().flatMap(({ image }) => (image ? keyOf(image) : [])),
    );
  }
}
