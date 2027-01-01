import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
  PickType,
} from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { LeaderboardQueryDto } from '../../leaderboards/dto/leaderboard-query.dto.js';

import { ReportPageQueryDto } from './report-page-query.dto.js';

export const CUSTOMER_REPORT_STRING_FILTER_FIELDS = ['name', 'email'] as const;
export const CUSTOMER_REPORT_NUMBER_FILTER_FIELDS = [
  'spending',
  'spendingRank',
  'visits',
  'visitsRank',
  'serial',
] as const;
const CUSTOMER_REPORT_FIELDS = [
  ...CUSTOMER_REPORT_STRING_FILTER_FIELDS,
  ...CUSTOMER_REPORT_NUMBER_FILTER_FIELDS,
] as const;
type CustomerReportField = (typeof CUSTOMER_REPORT_FIELDS)[number];

export class CustomerReportQueryDto extends PickType(LeaderboardQueryDto, [
  'period',
] as const) {}

export class CustomerReportPageQueryDto extends IntersectionType(
  CustomerReportQueryDto,
  ReportPageQueryDto,
) {
  @ApiPropertyOptional({
    enum: CUSTOMER_REPORT_FIELDS,
    enumName: 'CustomerReportFilterField',
    description: '姓名與 email 依文字篩選，其餘依數值比較',
  })
  @IsOptional()
  @IsIn(CUSTOMER_REPORT_FIELDS)
  filterField?: CustomerReportField;

  @ApiPropertyOptional({
    enum: CUSTOMER_REPORT_FIELDS,
    enumName: 'CustomerReportSortField',
    description: '省略時依消費金額名次，同名次依會員 id',
  })
  @IsOptional()
  @IsIn(CUSTOMER_REPORT_FIELDS)
  sortBy?: CustomerReportField;
}

export class CustomerReportRowDto {
  @ApiProperty() userId: string;

  @ApiProperty() name: string;

  @ApiProperty() email: string;

  @ApiProperty({ description: '淨消費金額：有效訂單扣掉已確認退款' })
  spending: number;

  @ApiProperty({ description: '消費金額名次，同分同名次（1、1、3）' })
  spendingRank: number;

  @ApiProperty({
    description: '來店天數：有效訂單的台北曆日數，線上買寄杯與餐券的訂單不算',
  })
  visits: number;

  @ApiProperty({ description: '來店天數名次，同分同名次（1、1、3）' })
  visitsRank: number;

  @ApiProperty({
    description:
      '第幾位顧客，依報表的門市或全品牌；還沒有取餐完成的訂單時為 null',
    nullable: true,
    type: Number,
  })
  serial: number | null;
}

export class CustomerReportResponseDto {
  @ApiProperty({ example: '2026-12' })
  period: string;

  @ApiProperty({
    description: '消費金額的幣別；全品牌只計新臺幣門市',
    example: 'TWD',
  })
  currency: string;

  @ApiProperty({
    description: '本頁的列，套用篩選、排序與分頁後',
    type: [CustomerReportRowDto],
  })
  rows: CustomerReportRowDto[];

  @ApiProperty({ description: '篩選後、分頁前的會員數' })
  total: number;
}
