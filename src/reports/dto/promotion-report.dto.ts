import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
} from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { ReportPageQueryDto } from './report-page-query.dto.js';
import { ReportRangeQueryDto } from './report-range-query.dto.js';

export const PROMOTION_REPORT_STRING_FILTER_FIELDS = ['name'] as const;
export const PROMOTION_REPORT_NUMBER_FILTER_FIELDS = [
  'orders',
  'quantity',
  'discount',
] as const;
const PROMOTION_REPORT_FIELDS = [
  ...PROMOTION_REPORT_STRING_FILTER_FIELDS,
  ...PROMOTION_REPORT_NUMBER_FILTER_FIELDS,
] as const;
type PromotionReportField = (typeof PROMOTION_REPORT_FIELDS)[number];

export class PromotionReportPageQueryDto extends IntersectionType(
  ReportRangeQueryDto,
  ReportPageQueryDto,
) {
  @ApiPropertyOptional({
    enum: PROMOTION_REPORT_FIELDS,
    enumName: 'PromotionReportFilterField',
    description: 'name 依請求語系的名稱篩選，其餘依數值比較',
  })
  @IsOptional()
  @IsIn(PROMOTION_REPORT_FIELDS)
  filterField?: PromotionReportField;

  @ApiPropertyOptional({
    enum: PROMOTION_REPORT_FIELDS,
    enumName: 'PromotionReportSortField',
    description: '省略時依折扣總額高到低',
  })
  @IsOptional()
  @IsIn(PROMOTION_REPORT_FIELDS)
  sortBy?: PromotionReportField;
}

export class PromotionReportTotalsDto {
  @ApiProperty({
    description:
      '計入時間落在區間內、有套用促銷的計入訂單數；合計中同一張訂單只算一次',
  })
  orders: number;

  @ApiProperty({
    description: '套用促銷的份數（含加購），扣除退款時間落在區間內的退款份數',
  })
  quantity: number;

  @ApiProperty({
    description:
      '上述份數比沒有促銷時少收的金額；不含優惠券、員工折扣與員工免費的品項',
  })
  discount: number;
}

export class PromotionReportRowDto extends PromotionReportTotalsDto {
  @ApiProperty() promotionId: string;

  @ApiProperty({
    description: '目前的促銷名稱（依請求語系）；已刪除時為最近一次訂單上的名稱',
  })
  name: string;
}

export class PromotionReportResponseDto {
  @ApiProperty({
    description: '本頁的列，套用篩選、排序與分頁後；只列區間內用過的促銷',
    type: [PromotionReportRowDto],
  })
  rows: PromotionReportRowDto[];

  @ApiProperty({ description: '篩選後、分頁前的促銷數' })
  total: number;

  @ApiProperty({
    description: '整份報表的合計，不受篩選與分頁影響',
    type: PromotionReportTotalsDto,
  })
  totals: PromotionReportTotalsDto;
}
