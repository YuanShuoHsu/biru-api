import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
} from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { BreakEvenItemRowDto } from './break-even-report.dto.js';
import { ReportPageQueryDto } from './report-page-query.dto.js';
import { ReportRangeQueryDto } from './report-range-query.dto.js';

export const MENU_ENGINEERING_CATEGORIES = [
  'star',
  'plowhorse',
  'puzzle',
  'dog',
] as const;
export type MenuEngineeringCategory =
  (typeof MENU_ENGINEERING_CATEGORIES)[number];

const CATEGORY_DESCRIPTION =
  'star：每份毛利與銷量都不低於門檻；plowhorse：每份毛利低、銷量高；puzzle：每份毛利高、銷量低；dog：兩者皆低；成本未設定或淨份數 ≤ 0 時為 null';

export const MENU_ENGINEERING_STRING_FILTER_FIELDS = ['name'] as const;
export const MENU_ENGINEERING_ENUM_FILTER_FIELDS = ['category'] as const;
export const MENU_ENGINEERING_NUMBER_FILTER_FIELDS = [
  'quantity',
  'revenue',
  'cost',
  'grossProfit',
  'grossMarginRate',
  'unitGrossProfit',
] as const;
const MENU_ENGINEERING_FIELDS = [
  ...MENU_ENGINEERING_STRING_FILTER_FIELDS,
  ...MENU_ENGINEERING_ENUM_FILTER_FIELDS,
  ...MENU_ENGINEERING_NUMBER_FILTER_FIELDS,
] as const;
type MenuEngineeringField = (typeof MENU_ENGINEERING_FIELDS)[number];

export class MenuEngineeringReportPageQueryDto extends IntersectionType(
  ReportRangeQueryDto,
  ReportPageQueryDto,
) {
  @ApiPropertyOptional({
    enum: MENU_ENGINEERING_FIELDS,
    enumName: 'MenuEngineeringFilterField',
    description:
      'name 依請求語系的名稱篩選，category 依分類值（is／not／isAnyOf），其餘依數值比較',
  })
  @IsOptional()
  @IsIn(MENU_ENGINEERING_FIELDS)
  filterField?: MenuEngineeringField;

  @ApiPropertyOptional({
    enum: MENU_ENGINEERING_FIELDS,
    enumName: 'MenuEngineeringSortField',
    description: '省略時依未稅營收高到低',
  })
  @IsOptional()
  @IsIn(MENU_ENGINEERING_FIELDS)
  sortBy?: MenuEngineeringField;
}

export class MenuEngineeringRowDto extends BreakEvenItemRowDto {
  @ApiProperty({
    description:
      '每份貢獻毛利：毛利 ÷ 淨份數；成本未設定或淨份數 ≤ 0 時為 null',
    nullable: true,
    type: Number,
  })
  unitGrossProfit: number | null;

  @ApiProperty({
    enum: MENU_ENGINEERING_CATEGORIES,
    enumName: 'MenuEngineeringCategory',
    nullable: true,
    description: CATEGORY_DESCRIPTION,
  })
  category: MenuEngineeringCategory | null;
}

export class MenuEngineeringPointDto {
  @ApiProperty() menuItemId: string;

  @ApiProperty({ description: '品項名稱（依請求語系）' }) name: string;

  @ApiProperty({ description: '淨售出份數（扣除退款份數）' })
  quantity: number;

  @ApiProperty({ description: '每份貢獻毛利：毛利 ÷ 淨份數' })
  unitGrossProfit: number;

  @ApiProperty({
    enum: MENU_ENGINEERING_CATEGORIES,
    enumName: 'MenuEngineeringCategory',
  })
  category: MenuEngineeringCategory;
}

export class MenuEngineeringCountsDto {
  @ApiProperty() star: number;

  @ApiProperty() plowhorse: number;

  @ApiProperty() puzzle: number;

  @ApiProperty() dog: number;

  @ApiProperty({
    description: '區間內有銷售或退款、但成本未設定而無法分類的品項數',
  })
  unpriced: number;
}

export class MenuEngineeringReportResponseDto {
  @ApiProperty({ description: '請求的 since，原樣回傳' })
  since: string;

  @ApiProperty({ description: '請求的 until（不含），原樣回傳' })
  until: string;

  @ApiProperty({
    description:
      '每份毛利門檻：可分類品項（成本已設定且淨份數 > 0）的毛利合計 ÷ 淨份數合計，即依份數加權的平均每份毛利；沒有可分類品項時為 null',
    nullable: true,
    type: Number,
  })
  marginThreshold: number | null;

  @ApiProperty({
    description:
      '銷量門檻：可分類品項的淨份數合計 ÷ 品項數 × 70%；沒有可分類品項時為 null',
    nullable: true,
    type: Number,
  })
  popularityThreshold: number | null;

  @ApiProperty({ type: MenuEngineeringCountsDto })
  counts: MenuEngineeringCountsDto;

  @ApiProperty({
    description: '所有可分類品項，供散佈圖使用；不受篩選、排序與分頁影響',
    type: [MenuEngineeringPointDto],
  })
  points: MenuEngineeringPointDto[];

  @ApiProperty({
    description: '品項，本頁的列，套用篩選、排序與分頁後',
    type: [MenuEngineeringRowDto],
  })
  rows: MenuEngineeringRowDto[];

  @ApiProperty({ description: '篩選後、分頁前的品項數' })
  total: number;
}
