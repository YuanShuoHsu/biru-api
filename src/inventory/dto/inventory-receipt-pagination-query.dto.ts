import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsRFC3339,
  IsString,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const INVENTORY_RECEIPT_STRING_FILTER_FIELDS = [
  'supplierName',
  'note',
] as const;
export const INVENTORY_RECEIPT_NUMBER_FILTER_FIELDS = [
  'itemCount',
  'totalCost',
] as const;
export const INVENTORY_RECEIPT_DATE_FILTER_FIELDS = [
  'receivedAt',
  'createdAt',
] as const;
export const INVENTORY_RECEIPT_BOOLEAN_FILTER_FIELDS = [
  'invoiceMissing',
] as const;
const INVENTORY_RECEIPT_ALL_FILTER_FIELDS = [
  ...INVENTORY_RECEIPT_STRING_FILTER_FIELDS,
  ...INVENTORY_RECEIPT_NUMBER_FILTER_FIELDS,
  ...INVENTORY_RECEIPT_DATE_FILTER_FIELDS,
  ...INVENTORY_RECEIPT_BOOLEAN_FILTER_FIELDS,
] as const;

export const INVENTORY_RECEIPT_PURCHASING_FIELDS: readonly string[] = [
  'supplierName',
  'totalCost',
  'invoiceMissing',
];

type InventoryReceiptFilterField =
  (typeof INVENTORY_RECEIPT_ALL_FILTER_FIELDS)[number];

const INVENTORY_RECEIPT_SORT_FIELDS = INVENTORY_RECEIPT_ALL_FILTER_FIELDS;

type InventoryReceiptSortField = (typeof INVENTORY_RECEIPT_SORT_FIELDS)[number];

export class InventoryReceiptPaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: INVENTORY_RECEIPT_ALL_FILTER_FIELDS,
    enumName: 'InventoryReceiptFilterField',
  })
  @IsOptional()
  @IsIn(INVENTORY_RECEIPT_ALL_FILTER_FIELDS)
  filterField?: InventoryReceiptFilterField;

  @ApiPropertyOptional({
    enum: INVENTORY_RECEIPT_SORT_FIELDS,
    enumName: 'InventoryReceiptSortField',
  })
  @IsOptional()
  @IsIn(INVENTORY_RECEIPT_SORT_FIELDS)
  sortBy?: InventoryReceiptSortField;

  @ApiPropertyOptional({ description: '需要 purchasing 讀取權限' })
  @IsOptional()
  @IsString()
  supplierId?: string;

  @ApiPropertyOptional({
    description: '只列還沒登記供應商帳單的進貨單；需要 purchasing 讀取權限',
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  unbilled?: boolean;

  @ApiPropertyOptional({
    description: '到貨時間起（含），須帶時區',
    format: 'date-time',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  since?: string;

  @ApiPropertyOptional({
    description: '到貨時間迄（不含），須帶時區',
    format: 'date-time',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  until?: string;
}

export class InventoryReceiptSuggestionQueryDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  supplierId: string;
}
