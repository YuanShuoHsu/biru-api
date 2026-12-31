import { Inject, Injectable } from '@nestjs/common';

import {
  type Column,
  type SQL,
  and,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
} from 'drizzle-orm';
import { I18nContext, I18nService } from 'nestjs-i18n';

import {
  DEFAULT_LANGUAGE,
  type LocalizedText,
  languagesEnum,
} from '../db/schema/enums.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import { menuItem } from '../db/schema/menus.js';
import { orderReviewItem } from '../db/schema/order-reviews.js';
import { order, orderItem } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import { toLanguage } from '../common/utils/language.js';
import { roundMoney } from '../common/utils/money.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { localize } from '../menus/menus-public.service.js';
import {
  COUNTED_AT,
  isConfirmedRefund,
  isCountedOrder,
} from '../orders/counted-orders.js';

import { redeemedValueMovements } from '../prepaid-plans/redeemed-value.js';

import {
  type ItemSalesReportGroupBy,
  type OrderSalesReportGroupBy,
  SALES_REPORT_ITEM_NUMBER_FILTER_FIELDS,
  SALES_REPORT_NUMBER_FILTER_FIELDS,
  type SalesReportPageQueryDto,
  type SalesReportQueryDto,
  type SalesReportResponseDto,
  type SalesReportRowDto,
  type SalesReportTotalsDto,
} from './dto/sales-report.dto.js';
import { pageReportRows } from './report-paging.js';
import { parseReportRange } from './report-range.js';

export const UNCATEGORIZED_KEY = 'uncategorized';

export const isItemGroupBy = (
  groupBy: SalesReportQueryDto['groupBy'],
): groupBy is ItemSalesReportGroupBy =>
  groupBy === 'menuItem' || groupBy === 'category';

export const sumRows = (rows: SalesReportTotalsDto[]) =>
  rows.reduce<SalesReportTotalsDto>(
    (sum, row) => ({
      orders: sum.orders + row.orders,
      revenue: roundMoney(sum.revenue + row.revenue),
      discount: roundMoney(sum.discount + row.discount),
      refunded: roundMoney(sum.refunded + row.refunded),
      net: roundMoney(sum.net + row.net),
    }),
    { orders: 0, revenue: 0, discount: 0, refunded: 0, net: 0 },
  );

export const byGroup =
  (groupBy: SalesReportQueryDto['groupBy']) =>
  (
    a: Pick<SalesReportRowDto, 'key' | 'revenue'>,
    b: Pick<SalesReportRowDto, 'key' | 'revenue'>,
  ) => {
    switch (groupBy) {
      case 'day':
        return a.key.localeCompare(b.key);
      case 'hour':
        return Number(a.key) - Number(b.key);
      default:
        return b.revenue - a.revenue || a.key.localeCompare(b.key);
    }
  };

export type StoreSalesRow = SalesReportRowDto & { organizationId: string };

const withoutStore = (rows: StoreSalesRow[]): SalesReportRowDto[] =>
  rows.map(({ organizationId: _organizationId, ...row }) => row);

const localTime = (at: SQL | Column) =>
  sql`${at} AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE}`;

const groupKeyOf = (groupBy: OrderSalesReportGroupBy, at: SQL | Column) =>
  ({
    day: sql<string>`to_char(${localTime(at)}, 'YYYY-MM-DD')`,
    hour: sql<string>`EXTRACT(HOUR FROM ${localTime(at)})::int::text`,
    paymentMethod: sql<string>`${order.paymentMethod}::text`,
    mode: sql<string>`${order.mode}::text`,
  })[groupBy];

const KEY_FILTER_TYPES = {
  day: 'dateFields',
  hour: 'numberFields',
  paymentMethod: 'enumFields',
  mode: 'enumFields',
} as const satisfies Record<OrderSalesReportGroupBy, string>;

@Injectable()
export class SalesReportService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async getSalesReport(
    organizationId: string,
    query: SalesReportPageQueryDto,
  ): Promise<SalesReportResponseDto> {
    const { groupBy } = query;
    const { since, until } = parseReportRange(query);

    const [[rows, totalRows], staffRows] = await Promise.all([
      isItemGroupBy(groupBy)
        ? Promise.all([
            this.itemRows(organizationId, since, until, groupBy),
            this.orderRows(organizationId, since, until),
          ])
        : this.orderRows(organizationId, since, until, groupBy).then(
            (orderRows) => [orderRows, orderRows] as const,
          ),
      this.orderRows(
        organizationId,
        since,
        until,
        undefined,
        isNotNull(order.staffEmployeeId),
      ),
    ]);
    rows.sort(byGroup(groupBy));

    const lang = toLanguage(I18nContext.current()?.lang);
    const isItemGroup = isItemGroupBy(groupBy);
    const keyType = isItemGroup ? undefined : KEY_FILTER_TYPES[groupBy];
    const keyIf = (type: (typeof KEY_FILTER_TYPES)[OrderSalesReportGroupBy]) =>
      keyType === type ? ['key'] : [];
    const fields = {
      stringFields: isItemGroup ? ['name'] : [],
      dateFields: keyIf('dateFields'),
      enumFields: keyIf('enumFields'),
      numberFields: [
        ...SALES_REPORT_NUMBER_FILTER_FIELDS,
        ...(isItemGroup ? SALES_REPORT_ITEM_NUMBER_FILTER_FIELDS : []),
        ...keyIf('numberFields'),
      ],
    };
    const sortBy = Object.values(fields).some((list) =>
      list.some((field) => field === query.sortBy),
    )
      ? query.sortBy
      : undefined;
    const page = pageReportRows(
      rows,
      {
        ...query,
        sortBy,
        ...(!isItemGroup && {
          quickFilterEnums: undefined,
          quickFilterValue: undefined,
        }),
      },
      {
        values: ({ key, name, ...amounts }) => ({
          ...amounts,
          key: groupBy === 'hour' ? Number(key) : key,
          name: localize(name, lang),
        }),
        ...fields,
        textFields: ['name'],
      },
    );

    return {
      groupBy,
      ...page,
      totals: sumRows(totalRows),
      staffSales: sumRows(staffRows),
    };
  }

  async orderRows(
    organizationId: string,
    since: Date,
    until: Date,
    groupBy?: OrderSalesReportGroupBy,
    filter?: SQL,
  ): Promise<SalesReportRowDto[]> {
    return withoutStore(
      await this.storeOrderRows(
        [organizationId],
        since,
        until,
        groupBy,
        filter,
      ),
    );
  }

  async storeOrderRows(
    organizationIds: string[],
    since: Date,
    until: Date,
    groupBy?: OrderSalesReportGroupBy,
    filter?: SQL,
  ): Promise<StoreSalesRow[]> {
    const [orderRows, refundRows, { rows: redeemedRows }] = await Promise.all([
      this.db
        .select({
          organizationId: order.sellerId,
          key: groupBy ? groupKeyOf(groupBy, COUNTED_AT) : sql<string>`''`,
          orders: count(),
          revenue: sql<number>`COALESCE(SUM(${order.total}), 0)`.mapWith(
            Number,
          ),
          discount: sql<number>`COALESCE(SUM(${order.discount}), 0)`.mapWith(
            Number,
          ),
        })
        .from(order)
        .where(
          and(
            inArray(order.sellerId, organizationIds),
            isCountedOrder,
            isNull(order.prepaidPlanId),
            gte(COUNTED_AT, utcTimestampParam(since)),
            lt(COUNTED_AT, utcTimestampParam(until)),
            filter,
          ),
        )
        .groupBy(sql`1`, sql`2`),
      this.db
        .select({
          organizationId: order.sellerId,
          key: groupBy
            ? groupKeyOf(groupBy, refund.createdAt)
            : sql<string>`''`,
          refunded: sql<number>`COALESCE(SUM(${refund.amount}), 0)`.mapWith(
            Number,
          ),
        })
        .from(refund)
        .innerJoin(order, eq(order.id, refund.orderId))
        .where(
          and(
            inArray(order.sellerId, organizationIds),
            isConfirmedRefund,
            isNull(order.prepaidPlanId),
            gte(refund.createdAt, utcTimestampParam(since)),
            lt(refund.createdAt, utcTimestampParam(until)),
            filter,
          ),
        )
        .groupBy(sql`1`, sql`2`),
      this.db.execute<{
        organizationId: string;
        key: string;
        redeemed: number;
        reversed: number;
      }>(sql`
        SELECT
          ${order.sellerId} AS "organizationId",
          ${groupBy ? groupKeyOf(groupBy, sql`movement.at`) : sql`''`} AS key,
          SUM(movement.redeemed)::float8 AS redeemed,
          SUM(movement.reversed)::float8 AS reversed
        FROM (${redeemedValueMovements(organizationIds, since, until)}) AS movement
        JOIN ${orderItem} ON ${orderItem.id} = movement.order_item_id
        JOIN ${order} ON ${order.id} = ${orderItem.orderId}
        WHERE ${filter ?? sql`true`}
        GROUP BY 1, 2
      `),
    ]);

    const rowsByKey = new Map<string, StoreSalesRow>();
    const rowOf = (organizationId: string, key: string) => {
      const id = `${organizationId}:${key}`;
      const row = rowsByKey.get(id) ?? {
        organizationId,
        key,
        orders: 0,
        revenue: 0,
        discount: 0,
        refunded: 0,
        net: 0,
      };
      rowsByKey.set(id, row);
      return row;
    };
    for (const { organizationId, key, ...sales } of orderRows)
      Object.assign(rowOf(organizationId, key), sales);
    for (const { organizationId, key, refunded } of refundRows)
      rowOf(organizationId, key).refunded = refunded;
    for (const { organizationId, key, redeemed, reversed } of redeemedRows) {
      const row = rowOf(organizationId, key);
      row.revenue = roundMoney(row.revenue + redeemed);
      row.refunded = roundMoney(row.refunded + reversed);
    }

    const rows = [...rowsByKey.values()];
    for (const row of rows) row.net = roundMoney(row.revenue - row.refunded);
    return rows;
  }

  async itemRows(
    organizationId: string,
    since: Date,
    until: Date,
    groupBy: ItemSalesReportGroupBy,
    filter?: SQL,
  ): Promise<SalesReportRowDto[]> {
    return withoutStore(
      await this.storeItemRows([organizationId], since, until, groupBy, filter),
    );
  }

  async storeItemRows(
    organizationIds: string[],
    since: Date,
    until: Date,
    groupBy: ItemSalesReportGroupBy | 'catalogItem',
    filter?: SQL,
  ): Promise<StoreSalesRow[]> {
    const itemName = sql`COALESCE(
      (array_agg(${catalogItem.name}))[1],
      jsonb_build_object(${DEFAULT_LANGUAGE}::text, (array_agg(part.menu_item_name ORDER BY ${orderItem.createdAt} DESC))[1])
    )`;
    const [key, name] = {
      menuItem: [sql`part.menu_item_id`, itemName],
      catalogItem: [
        sql`COALESCE(${catalogItem.id}, part.menu_item_id)`,
        itemName,
      ],
      category: [
        sql`COALESCE(${catalogSection.id}, ${UNCATEGORIZED_KEY})`,
        sql`(array_agg(${catalogSection.name}))[1]`,
      ],
    }[groupBy];

    const { rows } = await this.db.execute<{
      organizationId: string;
      key: string;
      name: LocalizedText | null;
      orders: number;
      quantity: number;
      refundedQuantity: number;
      revenue: number;
      discount: number;
      refunded: number;
      likes: number;
      dislikes: number;
    }>(sql`
      WITH sold AS (
        SELECT
          ${orderItem.id} AS order_item_id,
          ${order.id} AS order_id,
          ${orderItem.orderQuantity} AS quantity,
          ${orderItem.unitPrice} * ${orderItem.orderQuantity}
            / NULLIF(SUM(${orderItem.unitPrice} * ${orderItem.orderQuantity}) OVER (PARTITION BY ${order.id}), 0) AS share,
          ${order.subtotal} AS subtotal,
          COALESCE(${order.discount}, 0) AS order_discount,
          CASE WHEN bool_and(${orderItem.discount} IS NOT NULL) OVER (PARTITION BY ${order.id})
            THEN ${orderItem.discount} END AS line_discount,
          feedback.likes,
          feedback.dislikes
        FROM ${orderItem}
        JOIN ${order} ON ${order.id} = ${orderItem.orderId}
        CROSS JOIN LATERAL (
          SELECT
            COUNT(*) FILTER (WHERE ${orderReviewItem.liked}) AS likes,
            COUNT(*) FILTER (WHERE NOT ${orderReviewItem.liked}) AS dislikes
          FROM ${orderReviewItem}
          WHERE ${orderReviewItem.orderItemId} = ${orderItem.id}
        ) AS feedback
        WHERE ${and(
          inArray(order.sellerId, organizationIds),
          isCountedOrder,
          isNull(order.prepaidPlanId),
          gte(COUNTED_AT, utcTimestampParam(since)),
          lt(COUNTED_AT, utcTimestampParam(until)),
        )}
      ),
      refunded AS (
        SELECT
          ${refund.id} AS refund_id,
          ${refund.amount} AS amount,
          refunded_item.value ->> 'orderItemId' AS order_item_id,
          (refunded_item.value ->> 'quantity')::int AS quantity,
          GREATEST((refunded_item.value ->> 'amount')::numeric - CASE
            WHEN NOT EXISTS (
              SELECT 1 FROM ${orderItem} AS sibling
              WHERE sibling.order_id = ${refund.orderId} AND sibling.discount IS NULL
            )
            THEN ${orderItem.discount} * (refunded_item.value ->> 'quantity')::int / ${orderItem.orderQuantity}
            ELSE 0
          END, 0) AS weight
        FROM ${refund}
        JOIN ${order} ON ${order.id} = ${refund.orderId}
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(${refund.items}, '[]'::jsonb)) AS refunded_item
        LEFT JOIN ${orderItem} ON ${orderItem.id} = refunded_item.value ->> 'orderItemId'
        WHERE ${and(
          inArray(order.sellerId, organizationIds),
          isConfirmedRefund,
          isNull(order.prepaidPlanId),
          gte(refund.createdAt, utcTimestampParam(since)),
          lt(refund.createdAt, utcTimestampParam(until)),
        )}
      ),
      line AS (
        SELECT
          order_item_id,
          order_id,
          quantity,
          0 AS refunded_quantity,
          share * subtotal - COALESCE(line_discount, share * order_discount) AS revenue,
          COALESCE(line_discount, share * order_discount) AS discount,
          0 AS refunded,
          0 AS redeemed,
          0 AS reversed,
          likes,
          dislikes
        FROM sold
        UNION ALL
        SELECT
          order_item_id,
          NULL,
          0,
          quantity,
          0,
          0,
          amount * weight / NULLIF(SUM(weight) OVER (PARTITION BY refund_id), 0),
          0,
          0,
          0,
          0
        FROM refunded
        UNION ALL
        SELECT order_item_id, NULL, 0, 0, 0, 0, 0, redeemed, reversed, 0, 0
        FROM (${redeemedValueMovements(organizationIds, since, until)}) AS movement
      )
      SELECT
        ${order.sellerId} AS "organizationId",
        ${key} AS key,
        ${name} AS name,
        COUNT(DISTINCT line.order_id)::int AS orders,
        SUM(line.quantity)::int AS quantity,
        SUM(line.refunded_quantity)::int AS "refundedQuantity",
        ROUND(COALESCE(SUM(part.share * line.revenue), 0) + COALESCE(SUM(line.redeemed) FILTER (WHERE part.is_main), 0), 2)::float8 AS revenue,
        ROUND(COALESCE(SUM(part.share * line.discount), 0), 2)::float8 AS discount,
        ROUND(COALESCE(SUM(part.share * line.refunded), 0) + COALESCE(SUM(line.reversed) FILTER (WHERE part.is_main), 0), 2)::float8 AS refunded,
        COALESCE(SUM(line.likes) FILTER (WHERE part.is_main), 0)::int AS likes,
        COALESCE(SUM(line.dislikes) FILTER (WHERE part.is_main), 0)::int AS dislikes
      FROM line
      JOIN ${orderItem} ON ${orderItem.id} = line.order_item_id
      JOIN ${order} ON ${order.id} = ${orderItem.orderId}
      CROSS JOIN LATERAL (
        WITH add_on AS (
          SELECT
            add_on.value ->> 'menuItemId' AS menu_item_id,
            add_on.value ->> 'catalogItemId' AS catalog_item_id,
            add_on.value ->> 'menuItemName' AS menu_item_name,
            add_on.value ->> 'comboGroupId' IS NOT NULL AS in_combo,
            COALESCE(add_on.value ->> 'listPrice', add_on.value ->> 'unitPrice')::numeric + COALESCE((
              SELECT SUM((modifier.value ->> 'priceAdjustment')::numeric)
              FROM jsonb_array_elements(add_on.value -> 'modifiers') AS modifier
            ), 0) AS price
          FROM jsonb_array_elements(COALESCE(${orderItem.addOns}, '[]'::jsonb)) AS add_on
        ),
        base AS (
          SELECT
            ${orderItem.unitPrice} - COALESCE(SUM(price) FILTER (WHERE NOT in_combo), 0) AS price,
            NULLIF(SUM(price) FILTER (WHERE in_combo), 0) AS combo_list_price
          FROM add_on
        )
        SELECT
          ${orderItem.menuItemId},
          ${orderItem.catalogItemId},
          ${orderItem.menuItemName},
          CASE WHEN base.combo_list_price IS NULL THEN base.price ELSE 0 END
            / NULLIF(${orderItem.unitPrice}, 0),
          true
        FROM base
        UNION ALL
        SELECT
          add_on.menu_item_id,
          add_on.catalog_item_id,
          add_on.menu_item_name,
          CASE WHEN add_on.in_combo
            THEN COALESCE(base.price * add_on.price / base.combo_list_price, 0)
            ELSE add_on.price
          END / NULLIF(${orderItem.unitPrice}, 0),
          false
        FROM add_on
        CROSS JOIN base
      ) AS part(menu_item_id, catalog_item_id, menu_item_name, share, is_main)
      LEFT JOIN ${menuItem} ON ${menuItem.id} = part.menu_item_id
      LEFT JOIN ${catalogItem} ON ${catalogItem.id} = COALESCE(part.catalog_item_id, ${menuItem.catalogItemId})
      LEFT JOIN ${catalogSection} ON ${catalogSection.id} = ${catalogItem.catalogSectionId}
      WHERE ${filter ?? sql`true`}
      GROUP BY 1, 2
    `);

    return rows.map((row) => ({
      ...row,
      name:
        groupBy === 'category' && row.key === UNCATEGORIZED_KEY
          ? this.uncategorizedName()
          : row.name,
      net: roundMoney(row.revenue - row.refunded),
    }));
  }

  private uncategorizedName(): LocalizedText {
    return Object.fromEntries(
      languagesEnum.enumValues.map((lang) => [
        lang,
        this.i18n.t('common.reports.uncategorized', { lang }),
      ]),
    );
  }
}
