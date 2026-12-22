import { Inject, Injectable, NotFoundException } from '@nestjs/common';

import {
  SQL,
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { UAParser } from 'ua-parser-js';

import {
  buildDateFilterCondition,
  buildFilterCondition,
  buildPhoneFilterCondition,
  buildQuickFilterCondition,
  buildStringFilterCondition,
  escapeLike,
  localTimeText,
  NO_VALUE_OPERATORS,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import { getDeletableUserIds } from '../auth/deletion-guards.js';
import type { StatsBucketQueryDto } from '../common/dto/stats-bucket-query.dto.js';
import {
  getStatsWindow,
  utcTimestampParam,
} from '../common/utils/stats-buckets.js';
import * as schema from '../db/schema/index.js';
import type { UserRole } from '../db/schema/users.js';
import { user, userRoles } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  imageRefUrl,
  imageVersion,
  parseImageDataUrl,
  withImageRefs,
} from '../images/image-url.js';

import type {
  BooleanFilterField,
  DateFilterField,
  DateFilterOperator,
  EnumFilterField,
  EnumFilterOperator,
  ListUsersQueryDto,
  StringFilterField,
  TextFilterOperator,
} from './dto/list-users-query.dto.js';
import {
  BOOLEAN_FILTER_FIELDS,
  DATE_FILTER_FIELDS,
  ENUM_FILTER_FIELDS,
  ENUM_FILTER_OPERATORS,
  STRING_FILTER_FIELDS,
} from './dto/list-users-query.dto.js';
import type { UserImageParamsDto } from './dto/user-image-params.dto.js';
import type { UserListResponseDto } from './dto/user-response.dto.js';
import {
  USER_SESSION_DATE_FILTER_FIELDS,
  USER_SESSION_STRING_FILTER_FIELDS,
  type UserSessionPaginationQueryDto,
} from './dto/user-session-pagination-query.dto.js';
import type { UserSessionListResponseDto } from './dto/user-session-response.dto.js';
import type { UserStatsResponseDto } from './dto/user-stats.dto.js';

const buildEnumFilterCondition = (
  field: typeof user.role,
  operator: EnumFilterOperator,
  value: string,
): SQL | undefined => {
  const values = value
    .split(',')
    .filter((entry): entry is UserRole =>
      userRoles.includes(entry as UserRole),
    );
  if (values.length === 0) return undefined;

  switch (operator) {
    case 'is':
      return eq(field, values[0]);
    case 'not':
      return or(ne(field, values[0]), isNull(field));
    case 'isAnyOf':
      return values.length === 1
        ? eq(field, values[0])
        : inArray(field, values);
  }
};

const isBannedNow = (): SQL =>
  and(
    sql`coalesce(${user.banned}, false)`,
    or(isNull(user.banExpires), gt(user.banExpires, new Date())),
  )!;

type UserBooleanColumn = (typeof user)[BooleanFilterField];

const booleanEquals = (field: UserBooleanColumn, value: boolean): SQL => {
  if (field !== user.banned) return eq(field, value);

  return value ? isBannedNow() : not(isBannedNow());
};

const buildBooleanFilterCondition = (
  field: UserBooleanColumn,
  operator: EnumFilterOperator,
  value: string,
): SQL | undefined => {
  const boolValues = value
    .split(',')
    .filter(Boolean)
    .map((v) => v === 'true');
  if (boolValues.length === 0) return undefined;

  switch (operator) {
    case 'is':
      return booleanEquals(field, boolValues[0]);
    case 'not':
      return booleanEquals(field, !boolValues[0]);
    case 'isAnyOf':
      if (boolValues.length >= 2) return undefined;
      return booleanEquals(field, boolValues[0]);
  }
};

// 快速搜尋的布林欄位可同時命中兩個標籤(已停權+使用中),兩者都要納入 OR
const buildBooleanQuickFilterCondition = (
  column: UserBooleanColumn,
  value: string,
): SQL | undefined => {
  const values = value.split(',').filter(Boolean);

  return or(...values.map((entry) => booleanEquals(column, entry === 'true')));
};

const buildColumnFilterCondition = (
  filterField: NonNullable<ListUsersQueryDto['filterField']>,
  filterOperator: NonNullable<ListUsersQueryDto['filterOperator']>,
  filterValue: string | undefined,
): SQL | undefined => {
  const isEnumOp = (ENUM_FILTER_OPERATORS as readonly string[]).includes(
    filterOperator,
  );

  if ((STRING_FILTER_FIELDS as readonly string[]).includes(filterField)) {
    if (isEnumOp && filterOperator !== 'isAnyOf') return undefined;
    if (!filterValue && !NO_VALUE_OPERATORS.includes(filterOperator))
      return undefined;

    const buildTextCondition =
      filterField === 'phoneNumber'
        ? buildPhoneFilterCondition
        : buildStringFilterCondition;

    return buildTextCondition(
      user[filterField as StringFilterField],
      filterOperator as TextFilterOperator,
      filterValue ?? '',
    );
  }

  if ((DATE_FILTER_FIELDS as readonly string[]).includes(filterField)) {
    return buildDateFilterCondition(
      user[filterField as DateFilterField],
      filterOperator as DateFilterOperator,
      filterValue ?? '',
    );
  }

  if (!isEnumOp || !filterValue) return undefined;

  if ((ENUM_FILTER_FIELDS as readonly string[]).includes(filterField)) {
    return buildEnumFilterCondition(
      user[filterField as EnumFilterField],
      filterOperator as EnumFilterOperator,
      filterValue,
    );
  }

  if ((BOOLEAN_FILTER_FIELDS as readonly string[]).includes(filterField)) {
    return buildBooleanFilterCondition(
      user[filterField as BooleanFilterField],
      filterOperator as EnumFilterOperator,
      filterValue,
    );
  }
};

const USER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  phoneNumber: 'last',
  role: 'last',
};

// 要與 biru-admin 的 formatUserAgent 相同，否則搜尋與畫面對不上
const deviceNameOf = (userAgent: string) => {
  const { browser, os } = new UAParser(userAgent).getResult();

  return [browser.name, os.name].filter(Boolean).join(' · ') || null;
};

const USER_SESSION_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  userAgent: 'last',
  ipAddress: 'last',
};

@Injectable()
export class UsersService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listUsers(query: ListUsersQueryDto): Promise<UserListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      sortBy = 'createdAt',
      sortDirection = 'desc',
      quickFilterEnums,
      quickFilterValue,
      filterField,
      filterOperator,
      filterValue,
    } = query;

    const quickFilterCondition = buildQuickFilterCondition({
      customConditions: {
        banned: (value) => buildBooleanQuickFilterCondition(user.banned, value),
        emailSubscribed: (value) =>
          buildBooleanQuickFilterCondition(user.emailSubscribed, value),
        emailVerified: (value) =>
          buildBooleanQuickFilterCondition(user.emailVerified, value),
        role: (value) => buildEnumFilterCondition(user.role, 'isAnyOf', value),
      },
      fieldMap: {},
      quickFilterEnums,
      quickFilterValue,
      textConditions: (value) => [
        ilike(user.name, `%${escapeLike(value)}%`),
        ilike(user.bio, `%${escapeLike(value)}%`),
        ilike(user.email, `%${escapeLike(value)}%`),
        buildPhoneFilterCondition(user.phoneNumber, 'contains', value),
        ilike(localTimeText(user.createdAt), `%${escapeLike(value)}%`),
      ],
    });

    const columnFilterCondition =
      filterField && filterOperator
        ? buildColumnFilterCondition(filterField, filterOperator, filterValue)
        : undefined;

    const where = and(quickFilterCondition, columnFilterCondition);

    const sortColumn = sortBy === 'banned' ? isBannedNow() : user[sortBy];
    const orderBy = orderByDirection(
      sortColumn,
      sortDirection,
      USER_SORT_NULLS[sortBy],
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: user.id,
          role: user.role,
          banned: user.banned,
          banReason: user.banReason,
          banExpires: user.banExpires,
          bio: user.bio,
          name: user.name,
          createdAt: user.createdAt,
          email: user.email,
          emailSubscribed: user.emailSubscribed,
          emailVerified: user.emailVerified,
          firstName: user.firstName,
          lang: user.lang,
          lastName: user.lastName,
          phoneNumber: user.phoneNumber,
        })
        .from(user)
        .where(where)
        .orderBy(orderBy, asc(user.id))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(user).where(where),
    ]);

    const userIds = data.map(({ id }) => id);
    const [rows, sessions, deletableUserIds] = await Promise.all([
      withImageRefs(this.db, user, data),
      userIds.length
        ? this.db
            .selectDistinct({ userId: schema.session.userId })
            .from(schema.session)
            .where(inArray(schema.session.userId, userIds))
        : [],
      getDeletableUserIds(userIds),
    ]);
    const sessionUserIds = new Set(sessions.map(({ userId }) => userId));

    return {
      data: rows.map(({ imageRef, ...row }) => ({
        ...row,
        imageUrl: imageRefUrl(
          imageRef,
          (version, extension) =>
            `/api/users/${row.id}/image/${version}.${extension}`,
        ),
        deletable: deletableUserIds.has(row.id),
        hasSession: sessionUserIds.has(row.id),
      })),
      total,
    };
  }

  async listUserSessions(
    userId: string,
    query: UserSessionPaginationQueryDto,
  ): Promise<UserSessionListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy = 'createdAt',
      sortDirection = 'desc',
    } = query;

    const { session } = schema;
    const impersonator = alias(user, 'impersonator');

    const userAgents = await this.db
      .selectDistinct({ userAgent: session.userAgent })
      .from(session)
      .where(and(eq(session.userId, userId), isNotNull(session.userAgent)));
    const deviceName = userAgents.length
      ? sql`CASE ${session.userAgent} ${sql.join(
          userAgents.map(
            ({ userAgent }) =>
              sql`WHEN ${userAgent} THEN ${deviceNameOf(userAgent!)}::text`,
          ),
          sql` `,
        )} END`
      : sql`NULL::text`;

    const fieldMap = {
      userAgent: deviceName,
      ipAddress: session.ipAddress,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    };

    const where = and(
      eq(session.userId, userId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            USER_SESSION_STRING_FILTER_FIELDS,
            USER_SESSION_DATE_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(deviceName, `%${escapeLike(value)}%`),
          ilike(session.ipAddress, `%${escapeLike(value)}%`),
          ilike(localTimeText(session.createdAt), `%${escapeLike(value)}%`),
          ilike(localTimeText(session.expiresAt), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: session.id,
          ipAddress: session.ipAddress,
          userAgent: session.userAgent,
          createdAt: session.createdAt,
          expiresAt: session.expiresAt,
          impersonatorName: impersonator.name,
          impersonatorEmail: impersonator.email,
        })
        .from(session)
        .leftJoin(impersonator, eq(impersonator.id, session.impersonatedBy))
        .where(where)
        .orderBy(
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            USER_SESSION_SORT_NULLS[sortBy],
          ),
          desc(session.id),
        )
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(session).where(where),
    ]);

    return { data, total };
  }

  async findImage({ id, version, extension }: UserImageParamsDto) {
    const [row] = await this.db
      .select({ image: user.image })
      .from(user)
      .where(eq(user.id, id));

    const parsed = row?.image ? parseImageDataUrl(row.image) : null;
    if (!row?.image || !parsed) throw new NotFoundException();

    return {
      current:
        imageVersion(row.image) === version && parsed.extension === extension,
      mimeType: parsed.mimeType,
      data: Buffer.from(parsed.base64, 'base64'),
    };
  }

  async getStats(query: StatsBucketQueryDto): Promise<UserStatsResponseDto> {
    const {
      bucketIndexOf,
      bucketStarts,
      previousSince,
      previousUntil,
      since,
      until,
    } = getStatsWindow(query);
    const createdIn = (from: Date, to: Date) =>
      and(
        gte(user.createdAt, utcTimestampParam(from)),
        lt(user.createdAt, utcTimestampParam(to)),
      );

    const [[{ total }], [{ subscribed }], bucketRows, [{ previous }]] =
      await Promise.all([
        this.db.select({ total: count() }).from(user),
        this.db
          .select({ subscribed: count() })
          .from(user)
          .where(eq(user.emailSubscribed, true)),
        this.db
          .select({ index: bucketIndexOf(user.createdAt), users: count() })
          .from(user)
          .where(createdIn(since, until))
          .groupBy(sql`1`),
        this.db
          .select({ previous: count() })
          .from(user)
          .where(createdIn(previousSince, previousUntil)),
      ]);

    const usersByIndex = new Map(
      bucketRows.map(({ index, users }) => [index, users]),
    );

    return {
      total,
      subscribed,
      buckets: bucketStarts.map((start, index) => ({
        start,
        users: usersByIndex.get(index) ?? 0,
      })),
      previous,
    };
  }
}
