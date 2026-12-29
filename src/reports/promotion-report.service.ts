import { Inject, Injectable } from '@nestjs/common';

import { eq, sql } from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import type { LocalizedText } from '../db/schema/enums.js';
import { orderItem } from '../db/schema/orders.js';
import { promotion } from '../db/schema/promotions.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import { toLanguage } from '../common/utils/language.js';
import { localize } from '../menus/menus-public.service.js';
import { orderItemMovements } from '../orders/counted-orders.js';

import {
  PROMOTION_REPORT_NUMBER_FILTER_FIELDS,
  PROMOTION_REPORT_STRING_FILTER_FIELDS,
  type PromotionReportPageQueryDto,
  type PromotionReportResponseDto,
} from './dto/promotion-report.dto.js';
import { pageReportRows } from './report-paging.js';
import { parseReportRange } from './report-range.js';

@Injectable()
export class PromotionReportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getPromotionReport(
    organizationId: string | undefined,
    query: PromotionReportPageQueryDto,
  ): Promise<PromotionReportResponseDto> {
    const { since, until } = parseReportRange(query);
    const { rows } = await this.db.execute<{
      promotionId: string;
      name: LocalizedText | null;
      snapshotName: string;
      orders: number;
      quantity: number;
      discount: string;
    }>(sql`
      WITH movements AS (${orderItemMovements(organizationId, since, until)}),
      used AS (
        SELECT
          applied.value ->> 'promotionId' AS promotion_id,
          (array_agg(applied.value ->> 'promotionName' ORDER BY ${orderItem.createdAt} DESC))[1] AS snapshot_name,
          (COUNT(DISTINCT ${orderItem.orderId}) FILTER (WHERE movements.quantity > 0))::int AS orders,
          SUM(movements.quantity)::int AS quantity,
          SUM(movements.quantity * (applied.value ->> 'discount')::numeric) AS discount
        FROM movements
        JOIN ${orderItem} ON ${orderItem.id} = movements.order_item_id
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(${orderItem.promotions}, '[]'::jsonb)) AS applied
        -- 免費員工餐本來就不收品項的錢，只算員工自己付的加購
        WHERE ${orderItem.staffBenefit} IS NULL OR applied.value ->> 'menuItemId' <> ${orderItem.menuItemId}
        GROUP BY 1
      )
      SELECT
        used.promotion_id AS "promotionId",
        ${promotion.name} AS name,
        used.snapshot_name AS "snapshotName",
        used.orders,
        used.quantity,
        used.discount::text AS discount
      FROM used
      LEFT JOIN ${promotion} ON ${eq(promotion.id, sql`used.promotion_id`)}
      ORDER BY used.discount DESC, 1
    `);

    const lang = toLanguage(I18nContext.current()?.lang);

    return pageReportRows(
      rows.map(({ name, snapshotName, discount, ...row }) => ({
        ...row,
        name: localize(name, lang) ?? snapshotName,
        discount: Number(discount),
      })),
      query,
      {
        values: ({ name, orders, quantity, discount }) => ({
          name,
          orders,
          quantity,
          discount,
        }),
        stringFields: PROMOTION_REPORT_STRING_FILTER_FIELDS,
        numberFields: PROMOTION_REPORT_NUMBER_FILTER_FIELDS,
        textFields: PROMOTION_REPORT_STRING_FILTER_FIELDS,
      },
    );
  }
}
