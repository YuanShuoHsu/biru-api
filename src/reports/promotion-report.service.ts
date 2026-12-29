import { Inject, Injectable } from '@nestjs/common';

import { isNull, sql } from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import type { LocalizedText } from '../db/schema/enums.js';
import { orderItem } from '../db/schema/orders.js';
import { promotion } from '../db/schema/promotions.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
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
    organizationId: string,
    query: PromotionReportPageQueryDto,
  ): Promise<PromotionReportResponseDto> {
    const { since, until } = parseReportRange(query);

    const { rows: usages } = await this.db.execute<{
      promotionId: string | null;
      name: LocalizedText | null;
      orderedName: string | null;
      orders: number;
      quantity: number;
      discount: number;
    }>(sql`
      WITH movement AS (${orderItemMovements(organizationId, since, until)}),
      usage AS (
        SELECT
          applied.value ->> 'promotionId' AS promotion_id,
          applied.value ->> 'promotionName' AS promotion_name,
          (applied.value ->> 'discount')::numeric AS discount,
          movement.quantity,
          ${orderItem.orderId} AS order_id,
          ${orderItem.createdAt} AS created_at
        FROM movement
        JOIN ${orderItem} ON ${orderItem.id} = movement.order_item_id
        CROSS JOIN LATERAL jsonb_array_elements(${orderItem.promotions}) AS applied
        WHERE ${isNull(orderItem.staffBenefit)}
      )
      SELECT
        usage.promotion_id AS "promotionId",
        (array_agg(${promotion.name}))[1] AS name,
        (array_agg(usage.promotion_name ORDER BY usage.created_at DESC))[1] AS "orderedName",
        COUNT(DISTINCT usage.order_id) FILTER (WHERE usage.quantity > 0)::int AS orders,
        COALESCE(SUM(usage.quantity), 0)::int AS quantity,
        COALESCE(SUM(usage.discount * usage.quantity), 0)::float8 AS discount
      FROM usage
      LEFT JOIN ${promotion} ON ${promotion.id} = usage.promotion_id
      GROUP BY GROUPING SETS ((usage.promotion_id), ())
    `);

    const lang = toLanguage(I18nContext.current()?.lang);
    const rows = usages
      .flatMap(({ name, orderedName, promotionId, ...usage }) =>
        promotionId === null
          ? []
          : [
              {
                promotionId,
                name: localize(name, lang) ?? orderedName ?? promotionId,
                ...usage,
              },
            ],
      )
      .sort((a, b) => b.discount - a.discount || a.name.localeCompare(b.name));
    const {
      orders = 0,
      quantity = 0,
      discount = 0,
    } = usages.find(({ promotionId }) => promotionId === null) ?? {};

    return {
      ...pageReportRows(rows, query, {
        values: ({ promotionId: _promotionId, ...row }) => row,
        stringFields: PROMOTION_REPORT_STRING_FILTER_FIELDS,
        numberFields: PROMOTION_REPORT_NUMBER_FILTER_FIELDS,
        textFields: PROMOTION_REPORT_STRING_FILTER_FIELDS,
      }),
      totals: { orders, quantity, discount },
    };
  }
}
