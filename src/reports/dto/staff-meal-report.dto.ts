import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
} from '@nestjs/swagger';

import { IsIn, IsOptional, Matches } from 'class-validator';

import { languagesEnum } from '../../db/schema/enums.js';

import { ReportPageQueryDto } from './report-page-query.dto.js';

export class StaffMealReportQueryDto {
  @ApiProperty({ description: '供餐月份', example: '2026-10' })
  @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/)
  month: string;
}

export class StaffMealRosterQueryDto extends StaffMealReportQueryDto {
  // 語言由 nestjs-i18n 解析；驗證會擋掉 DTO 沒有的參數，所以要列出來
  @ApiPropertyOptional({
    enum: languagesEnum.enumValues,
    description: '未帶或不支援時依 x-lang、Accept-Language',
  })
  @IsOptional()
  lang?: string;
}

export const STAFF_MEAL_REPORT_STRING_FILTER_FIELDS = ['employeeName'] as const;
export const STAFF_MEAL_REPORT_NUMBER_FILTER_FIELDS = [
  'meals',
  'drinks',
  'cost',
  'unpricedServings',
  'nonDeductible',
] as const;
const STAFF_MEAL_REPORT_FIELDS = [
  ...STAFF_MEAL_REPORT_STRING_FILTER_FIELDS,
  ...STAFF_MEAL_REPORT_NUMBER_FILTER_FIELDS,
] as const;
type StaffMealReportField = (typeof STAFF_MEAL_REPORT_FIELDS)[number];

export class StaffMealReportPageQueryDto extends IntersectionType(
  StaffMealReportQueryDto,
  ReportPageQueryDto,
) {
  @ApiPropertyOptional({
    enum: STAFF_MEAL_REPORT_FIELDS,
    enumName: 'StaffMealReportFilterField',
  })
  @IsOptional()
  @IsIn(STAFF_MEAL_REPORT_FIELDS)
  filterField?: StaffMealReportField;

  @ApiPropertyOptional({
    enum: STAFF_MEAL_REPORT_FIELDS,
    enumName: 'StaffMealReportSortField',
    description: '省略時依員工姓名排序',
  })
  @IsOptional()
  @IsIn(STAFF_MEAL_REPORT_FIELDS)
  sortBy?: StaffMealReportField;
}

export class StaffMealReportTotalsDto {
  @ApiProperty({ description: '免費員工餐份數，已扣掉退款' }) meals: number;

  @ApiProperty({ description: '免費飲料份數，已扣掉退款' }) drinks: number;

  @ApiProperty({
    description: '以目前食材價格計算的食譜成本，不含員工自己付費的加購與加價',
  })
  cost: number;

  @ApiProperty({
    description: '沒有食譜或食材未定價，成本未計入的份數',
  })
  unpricedServings: number;

  @ApiProperty({
    description: '每位員工當月成本超過上限、營所稅申報時不可列為費用的金額',
  })
  nonDeductible: number;
}

class StaffMealReportRowDto extends StaffMealReportTotalsDto {
  @ApiProperty() employeeId: string;

  @ApiProperty() employeeName: string;
}

export class StaffMealReportResponseDto {
  @ApiProperty() month: string;

  @ApiProperty({ description: '每人每月伙食費可列為費用的上限' })
  monthlyLimit: number;

  @ApiProperty({
    description: '本頁的列，套用篩選、排序與分頁後',
    isArray: true,
    type: StaffMealReportRowDto,
  })
  rows: StaffMealReportRowDto[];

  @ApiProperty({ description: '篩選後、分頁前的列數' })
  total: number;

  @ApiProperty({
    type: StaffMealReportTotalsDto,
    description: '整份報表的合計，不受篩選與分頁影響',
  })
  totals: StaffMealReportTotalsDto;
}
