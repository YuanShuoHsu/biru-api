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

export class PromotionReportRowDto {
  @ApiProperty() promotionId: string;

  @ApiProperty({
    description:
      '促銷目前的名稱（依請求語系）；促銷已刪除時為最近一筆訂單記下的名稱',
  })
  name: string;

  @ApiProperty({
    description: '期間內計入且用到這個促銷的訂單數，不因之後退款而減少',
  })
  orders: number;

  @ApiProperty({
    description:
      '折扣份數：主品項與加購各自計份，扣掉期間內退款的份數，可能為負',
  })
  quantity: number;

  @ApiProperty({
    description: '折扣總額：扣掉期間內退款份數的折扣，可能為負',
  })
  discount: number;
}

export class PromotionReportResponseDto {
  @ApiProperty({
    description: '本頁的列，套用篩選、排序與分頁後',
    type: [PromotionReportRowDto],
  })
  rows: PromotionReportRowDto[];

  @ApiProperty({ description: '篩選後、分頁前的促銷數' })
  total: number;
}
