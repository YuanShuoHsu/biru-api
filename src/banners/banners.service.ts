import { randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  eq,
  gt,
  ilike,
  isNull,
  lte,
  max,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { banner } from '../db/schema/banners.js';
import type { Language } from '../db/schema/enums.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { withImageUrl } from '../images/image-url.js';
import { MediaStorageService } from '../images/media-storage.service.js';
import { localize } from '../menus/menus-public.service.js';

import {
  buildFilterCondition,
  buildLocalizedTextFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import { reorderSortOrders } from '../common/utils/sort-order.js';

import {
  BANNER_DATE_FILTER_FIELDS,
  BANNER_ENUM_FILTER_FIELDS,
  BANNER_STRING_FILTER_FIELDS,
  type BannerPaginationQueryDto,
} from './dto/banner-pagination-query.dto.js';
import { badRequestError, notFoundError } from './banner-errors.js';
import type { BannerResponseDto } from './dto/banner-response.dto.js';
import type { PublicBannerResponseDto } from './dto/public-banner-response.dto.js';
import type {
  CreateBannerDto,
  UpdateBannerDto,
} from './dto/create-banner.dto.js';

const toTimestamp = (
  value: string | null | undefined,
): Date | null | undefined => (value == null ? value : new Date(value));

const assertSchedule = (
  startsAt: Date | null | undefined,
  endsAt: Date | null | undefined,
): void => {
  if (startsAt && endsAt && startsAt >= endsAt)
    throw badRequestError('scheduleInvalid');
};

const nowUtc = sql`(now() AT TIME ZONE 'UTC')`;

const bannerStatusSql = sql`CASE
  WHEN NOT ${banner.isActive} THEN NULL
  WHEN ${banner.startsAt} > ${nowUtc} THEN 'scheduled'
  WHEN ${banner.endsAt} <= ${nowUtc} THEN 'ended'
  ELSE 'live' END`;

const bannerStatusOrderSql = sql`CASE
  WHEN NOT ${banner.isActive} THEN NULL
  WHEN ${banner.startsAt} > ${nowUtc} THEN 1
  WHEN ${banner.endsAt} <= ${nowUtc} THEN 3
  ELSE 2 END`;

const BANNER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  alt: 'last',
  url: 'last',
  status: 'last',
  startsAt: 'last',
  endsAt: 'last',
};

@Injectable()
export class BannersService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly imageStorage: ImageStorageService,
    private readonly mediaStorage: MediaStorageService,
  ) {}

  async findAllActive(lang: Language): Promise<PublicBannerResponseDto[]> {
    const now = new Date();

    const rows = await this.db.query.banner.findMany({
      columns: {
        id: true,
        alt: true,
        image: true,
        mediaType: true,
        mediaUrl: true,
        url: true,
      },
      where: and(
        eq(banner.isActive, true),
        or(isNull(banner.startsAt), lte(banner.startsAt, now)),
        or(isNull(banner.endsAt), gt(banner.endsAt, now)),
      ),
      orderBy: [asc(banner.sortOrder), asc(banner.createdAt), asc(banner.id)],
    });

    return rows.map(({ alt, url, ...row }) => ({
      id: row.id,
      imageUrl: row.image,
      mediaType: row.mediaType,
      mediaUrl: row.mediaUrl,
      alt: localize(alt, lang) ?? '',
      url,
    }));
  }

  async findAll(
    query: BannerPaginationQueryDto = {},
  ): Promise<{ data: BannerResponseDto[]; total: number }> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;

    const bannerFieldMap: Record<string, Column | SQL> = {
      url: banner.url,
      isActive: sql`${banner.isActive}::text`,
      status: bannerStatusSql,
      startsAt: banner.startsAt,
      endsAt: banner.endsAt,
      createdAt: banner.createdAt,
      updatedAt: banner.updatedAt,
    };

    const orderBy = sortBy
      ? [
          orderByDirection(
            sortBy === 'alt'
              ? localizedTextSql(
                  banner.alt,
                  toLanguage(I18nContext.current()?.lang),
                )
              : sortBy === 'status'
                ? bannerStatusOrderSql
                : bannerFieldMap[sortBy],
            sortDirection,
            BANNER_SORT_NULLS[sortBy],
          ),
          asc(banner.createdAt),
          asc(banner.id),
        ]
      : [asc(banner.sortOrder), asc(banner.createdAt), asc(banner.id)];

    const where = and(
      filterField === 'alt' && filterOperator
        ? buildLocalizedTextFilterCondition(
            banner.alt,
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              bannerFieldMap,
              BANNER_STRING_FILTER_FIELDS,
              BANNER_DATE_FILTER_FIELDS,
              BANNER_ENUM_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        enumFields: BANNER_ENUM_FILTER_FIELDS,
        fieldMap: bannerFieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          buildLocalizedTextFilterCondition(banner.alt, 'contains', value),
          ilike(banner.url, `%${escapeLike(value)}%`),
          ilike(localTimeText(banner.startsAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(banner.endsAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(banner.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(banner.updatedAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.db.query.banner.findMany({
        where,
        orderBy,
        limit,
        offset,
      }),
      this.db.select({ total: count() }).from(banner).where(where),
    ]);

    return {
      data: data.map(withImageUrl),
      total,
    };
  }

  async create(dto: CreateBannerDto): Promise<BannerResponseDto> {
    const startsAt = toTimestamp(dto.startsAt);
    const endsAt = toTimestamp(dto.endsAt);
    assertSchedule(startsAt, endsAt);

    const [{ maxSortOrder }] = await this.db
      .select({ maxSortOrder: max(banner.sortOrder) })
      .from(banner);

    const [created] = await this.db
      .insert(banner)
      .values({
        id: randomUUID(),
        image: this.imageStorage.requireUploaded('banner', dto.image),
        ...(await this.mediaStorage.requireSingleMedia(dto)),
        alt: dto.alt,
        url: dto.url,
        isActive: dto.isActive ?? true,
        startsAt,
        endsAt,
        sortOrder: dto.sortOrder ?? (maxSortOrder ?? -1) + 1,
      })
      .returning();

    return withImageUrl(created);
  }

  async update(
    bannerId: string,
    dto: UpdateBannerDto,
  ): Promise<BannerResponseDto> {
    if (Object.values(dto).every((value) => value === undefined)) {
      const current = await this.db.query.banner.findFirst({
        where: eq(banner.id, bannerId),
      });
      if (!current) throw notFoundError('bannerNotFound');

      return withImageUrl(current);
    }

    const { startsAt, endsAt, ...fields } = dto;
    const current = await this.db.query.banner.findFirst({
      where: eq(banner.id, bannerId),
      columns: {
        endsAt: true,
        mediaType: true,
        mediaUrl: true,
        startsAt: true,
      },
    });
    if (!current) throw notFoundError('bannerNotFound');

    if (startsAt !== undefined || endsAt !== undefined)
      assertSchedule(
        startsAt === undefined ? current.startsAt : toTimestamp(startsAt),
        endsAt === undefined ? current.endsAt : toTimestamp(endsAt),
      );

    const [updated] = await this.db
      .update(banner)
      .set({
        ...fields,
        image: this.imageStorage.requireUploaded('banner', fields.image),
        ...(await this.mediaStorage.requireSingleMedia(fields, current)),
        startsAt: toTimestamp(startsAt),
        endsAt: toTimestamp(endsAt),
      })
      .where(eq(banner.id, bannerId))
      .returning();
    if (!updated) throw notFoundError('bannerNotFound');

    return withImageUrl(updated);
  }

  async remove(bannerId: string): Promise<void> {
    const deleted = await this.db
      .delete(banner)
      .where(eq(banner.id, bannerId))
      .returning({ id: banner.id });
    if (deleted.length === 0) throw notFoundError('bannerNotFound');
  }

  async removeMany(ids: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const id of ids) {
        await startDeletedRecordBatch(tx);
        const deleted = await tx
          .delete(banner)
          .where(eq(banner.id, id))
          .returning({ id: banner.id });
        if (!deleted.length) throw notFoundError('bannerNotFound');
      }
    });
  }

  async reorder(ids: string[]): Promise<void> {
    await reorderSortOrders(this.db, banner, ids);
  }
}
