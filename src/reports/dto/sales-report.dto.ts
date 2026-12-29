import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
} from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

import { ReportPageQueryDto } from './report-page-query.dto.js';
import { ReportRangeQueryDto } from './report-range-query.dto.js';

const ORDER_SALES_REPORT_GROUP_BYS = [
  'day',
  'hour',
  'paymentMethod',
  'mode',
] as const;
export type OrderSalesReportGroupBy =
  (typeof ORDER_SALES_REPORT_GROUP_BYS)[number];

const ITEM_SALES_REPORT_GROUP_BYS = ['menuItem', 'category'] as const;
export type ItemSalesReportGroupBy =
  (typeof ITEM_SALES_REPORT_GROUP_BYS)[number];

const SALES_REPORT_GROUP_BYS = [
  ...ORDER_SALES_REPORT_GROUP_BYS,
  ...ITEM_SALES_REPORT_GROUP_BYS,
] as const;
type SalesReportGroupBy = (typeof SALES_REPORT_GROUP_BYS)[number];

export class SalesReportQueryDto extends ReportRangeQueryDto {
  @ApiProperty({
    enum: SALES_REPORT_GROUP_BYS,
    enumName: 'SalesReportGroupBy',
  })
  @IsIn(SALES_REPORT_GROUP_BYS)
  groupBy: SalesReportGroupBy;
}

const SALES_REPORT_GROUP_FIELDS = ['key', 'name'] as const;
export const SALES_REPORT_NUMBER_FILTER_FIELDS = [
  'orders',
  'revenue',
  'discount',
  'refunded',
  'net',
] as const;
export const SALES_REPORT_ITEM_NUMBER_FILTER_FIELDS = [
  'quantity',
  'refundedQuantity',
  'likes',
  'dislikes',
] as const;
const SALES_REPORT_FIELDS = [
  ...SALES_REPORT_GROUP_FIELDS,
  ...SALES_REPORT_NUMBER_FILTER_FIELDS,
  ...SALES_REPORT_ITEM_NUMBER_FILTER_FIELDS,
] as const;
type SalesReportField = (typeof SALES_REPORT_FIELDS)[number];

export class SalesReportPageQueryDto extends IntersectionType(
  SalesReportQueryDto,
  ReportPageQueryDto,
) {
  @ApiPropertyOptional({
    enum: SALES_REPORT_FIELDS,
    enumName: 'SalesReportFilterField',
    description: 'name 依請求語系的名稱篩選',
  })
  @IsOptional()
  @IsIn(SALES_REPORT_FIELDS)
  filterField?: SalesReportField;

  @ApiPropertyOptional({
    enum: SALES_REPORT_FIELDS,
    enumName: 'SalesReportSortField',
    description:
      'name 依請求語系的名稱排序，hour 的 key 依數值排序；省略時依 rows 說明的預設順序',
  })
  @IsOptional()
  @IsIn(SALES_REPORT_FIELDS)
  sortBy?: SalesReportField;
}

export class SalesReportTotalsDto {
  @ApiProperty({ description: '計入時間落在區間內的計入訂單數' })
  declare orders: number;

  @ApiProperty({ description: '上述訂單的總額合計' })
  declare revenue: number;

  @ApiProperty({ description: '上述訂單的折扣合計' })
  declare discount: number;

  @ApiProperty({
    description:
      '退款時間落在區間內的確認退款金額；日／小時依退款時間歸組，付款方式／點餐方式依原訂單歸組，品項／分類依退款明細歸組',
  })
  refunded: number;

  @ApiProperty({ description: 'revenue 減 refunded' })
  net: number;
}

export class SalesReportRowDto extends SalesReportTotalsDto {
  @ApiProperty({
    description:
      '計入時間落在區間內的計入訂單數；menuItem／category 為含該品項或分類的訂單數，同一訂單會計入多列',
  })
  declare orders: number;

  @ApiProperty({
    description:
      '上述訂單的總額合計；menuItem／category 為訂單總額依品項小計分攤到該列的金額',
  })
  declare revenue: number;

  @ApiProperty({
    description:
      '上述訂單的折扣合計；menuItem／category 為整單折扣依品項小計分攤到該列的金額',
  })
  declare discount: number;

  @ApiProperty({
    description:
      'day：店家時區日期 YYYY-MM-DD；hour：店家時區小時 0–23；paymentMethod／mode：該列舉值；menuItem：品項 id；category：品項目前所屬菜單分類 id，品項已刪除或未分類為 uncategorized',
  })
  key: string;

  @ApiPropertyOptional({
    description:
      '僅 menuItem／category：目前的品項或分類名稱；品項已刪除時為最近一次訂單快照的名稱（以預設語系為 key 存放，快照當時未必是該語系的文字），未分類為各語系的「未分類」',
    type: LocalizedTextDto,
    nullable: true,
  })
  name?: LocalizedText | null;

  @ApiPropertyOptional({
    description: '僅 menuItem／category：售出份數，含被加購的次數',
  })
  quantity?: number;

  @ApiPropertyOptional({
    description: '僅 menuItem／category：退款時間落在區間內的退款份數',
  })
  refundedQuantity?: number;

  @ApiPropertyOptional({
    description:
      '僅 menuItem／category：上述訂單中該品項（不含被加購）的訂單品項收到的顧客回饋讚數',
  })
  likes?: number;

  @ApiPropertyOptional({
    description:
      '僅 menuItem／category：上述訂單中該品項（不含被加購）的訂單品項收到的顧客回饋倒讚數',
  })
  dislikes?: number;
}

export class SalesReportResponseDto {
  @ApiProperty({
    enum: SALES_REPORT_GROUP_BYS,
    enumName: 'SalesReportGroupBy',
  })
  groupBy: SalesReportGroupBy;

  @ApiProperty({
    description:
      '本頁的列，套用篩選、排序與分頁後；只列有訂單或退款的組；未指定排序時 day／hour 依 key 由小到大，其餘依 revenue 由大到小。menuItem／category 的金額依品項小計分攤整單折扣、依退款明細分攤退款，加購計入加購品項，套餐的營收依單點價比例計入選到的品項，四捨五入到分，加總可能與 totals 差幾分；沒有退款明細（refund.items 為空）的退款無法歸到品項，只計入 totals，此時 rows 加總會少整筆退款',
    type: [SalesReportRowDto],
  })
  rows: SalesReportRowDto[];

  @ApiProperty({ description: '篩選後、分頁前的列數' })
  total: number;

  @ApiProperty({
    type: SalesReportTotalsDto,
    description: '整份報表的合計，不受篩選與分頁影響',
  })
  totals: SalesReportTotalsDto;

  @ApiProperty({
    type: SalesReportTotalsDto,
    description:
      '員工銷售：totals 中屬於員工本人點餐的訂單，已包含在 totals 內。金額是員工實付（85 折與加購等），免費份數為 0；orders 含全額免費的訂單',
  })
  staffSales: SalesReportTotalsDto;
}
