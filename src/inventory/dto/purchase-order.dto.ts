import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsRFC3339,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  purchaseOrderSourceEnum,
  purchaseOrderStatusEnum,
  type PurchaseOrderSource,
  type PurchaseOrderStatus,
  type UnitCode,
} from '../../db/schema/inventory.js';

export const PURCHASE_ORDER_STRING_FILTER_FIELDS = [
  'supplierName',
  'createdByEmail',
  'note',
] as const;
export const PURCHASE_ORDER_NUMBER_FILTER_FIELDS = [
  'itemCount',
  'totalPrice',
] as const;
export const PURCHASE_ORDER_DATE_FILTER_FIELDS = [
  'submittedAt',
  'createdAt',
] as const;
export const PURCHASE_ORDER_ENUM_FILTER_FIELDS = ['status'] as const;
const PURCHASE_ORDER_ALL_FILTER_FIELDS = [
  ...PURCHASE_ORDER_STRING_FILTER_FIELDS,
  ...PURCHASE_ORDER_NUMBER_FILTER_FIELDS,
  ...PURCHASE_ORDER_DATE_FILTER_FIELDS,
  ...PURCHASE_ORDER_ENUM_FILTER_FIELDS,
] as const;

type PurchaseOrderFilterField =
  (typeof PURCHASE_ORDER_ALL_FILTER_FIELDS)[number];

const PURCHASE_ORDER_SORT_FIELDS = PURCHASE_ORDER_ALL_FILTER_FIELDS;

type PurchaseOrderSortField = (typeof PURCHASE_ORDER_SORT_FIELDS)[number];

class PurchaseOrderItemInputDto {
  @ApiProperty()
  @IsString()
  ingredientId: string;

  @ApiProperty({ example: '2', description: '叫貨的包裝數' })
  @Matches(/^(?=.*[1-9])\d{1,6}(\.\d{1,3})?$/)
  @IsNumberString()
  quantity: string;
}

export class CreatePurchaseOrderDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  supplierId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({
    type: [PurchaseOrderItemInputDto],
    description: '單價一律取食材目前的包裝價格',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique((item: PurchaseOrderItemInputDto) => item.ingredientId)
  @ValidateNested({ each: true })
  @Type(() => PurchaseOrderItemInputDto)
  items: PurchaseOrderItemInputDto[];
}

export class UpdatePurchaseOrderDto extends PartialType(
  OmitType(CreatePurchaseOrderDto, ['supplierId'] as const),
) {
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      '畫面讀到的 updatedAt；採購單之後被改過（例如每日排程補進品項）就回 409 purchaseOrderModified',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsRFC3339()
  @IsISO8601({ strict: true })
  expectedUpdatedAt?: string;
}

export class SubmitPurchaseOrderDto extends PickType(UpdatePurchaseOrderDto, [
  'expectedUpdatedAt',
] as const) {}

export class PurchaseOrderQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: PURCHASE_ORDER_ALL_FILTER_FIELDS,
    enumName: 'PurchaseOrderFilterField',
  })
  @IsOptional()
  @IsIn(PURCHASE_ORDER_ALL_FILTER_FIELDS)
  filterField?: PurchaseOrderFilterField;

  @ApiPropertyOptional({
    enum: PURCHASE_ORDER_SORT_FIELDS,
    enumName: 'PurchaseOrderSortField',
  })
  @IsOptional()
  @IsIn(PURCHASE_ORDER_SORT_FIELDS)
  sortBy?: PurchaseOrderSortField;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplierId?: string;

  @ApiPropertyOptional({
    enum: purchaseOrderStatusEnum.enumValues,
    enumName: 'PurchaseOrderStatus',
  })
  @IsOptional()
  @IsIn(purchaseOrderStatusEnum.enumValues)
  status?: PurchaseOrderStatus;
}

class PurchaseOrderItemResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() ingredientId: string;
  @ApiProperty({ type: LocalizedTextDto }) ingredientName: LocalizedText;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty({
    description: '食材目前的供應商',
    nullable: true,
    type: String,
  })
  ingredientSupplierId: string | null;
  @ApiProperty({
    description: '食材目前一個包裝的報價',
    nullable: true,
    type: String,
  })
  ingredientPrice: string | null;
  @ApiProperty({
    description: '食材目前一個包裝的量；點收以包裝數入庫時依它換算',
    nullable: true,
    type: String,
  })
  ingredientPackageQuantity: string | null;
  @ApiProperty({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    description: 'ingredientPackageQuantity 的單位',
    nullable: true,
  })
  ingredientPackageUnitCode: UnitCode | null;
  @ApiProperty({
    description: '一個包裝的量，取自建立或修改草稿當時的食材規格',
  })
  packageQuantity: string;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  packageUnitCode: UnitCode;
  @ApiProperty({ description: '叫貨的包裝數' }) quantity: string;
  @ApiProperty({
    description: '一個包裝的價格，取自建立或修改草稿當時的食材報價',
    nullable: true,
    type: String,
  })
  unitPrice: string | null;
  @ApiProperty({
    example: '2000.000',
    description:
      '對照這張採購單點收的進貨合計，單位為食材的 unitCode；沒有到貨為 0.000',
  })
  receivedQuantity: string;
}

class PurchaseOrderUnorderedItemResponseDto extends PickType(
  PurchaseOrderItemResponseDto,
  ['ingredientId', 'ingredientName', 'unitCode', 'receivedQuantity'] as const,
) {}

export class PurchaseOrderResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty({ nullable: true, type: String }) supplierId: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierName: string | null;
  @ApiProperty({
    enum: purchaseOrderStatusEnum.enumValues,
    enumName: 'PurchaseOrderStatus',
  })
  status: PurchaseOrderStatus;
  @ApiProperty({
    enum: purchaseOrderSourceEnum.enumValues,
    enumName: 'PurchaseOrderSource',
    description: 'manual：成員手動建立；auto：每日依低庫存自動產生的草稿',
  })
  source: PurchaseOrderSource;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ nullable: true, type: Date }) submittedAt: Date | null;
  @ApiProperty() priceCurrency: string;
  @ApiProperty({
    description: '各項包裝數乘單價的合計；有未定價的品項時為 null',
    nullable: true,
    type: String,
  })
  totalPrice: string | null;
  @ApiProperty({ nullable: true, type: String }) createdBy: string | null;
  @ApiProperty({ nullable: true, type: String })
  createdByName: string | null;
  @ApiProperty({ nullable: true, type: String })
  createdByEmail: string | null;
  @ApiProperty({ type: [PurchaseOrderItemResponseDto] })
  items: PurchaseOrderItemResponseDto[];
  @ApiProperty({
    type: [PurchaseOrderUnorderedItemResponseDto],
    description: '對照這張採購單點收、但不在採購單上的食材（換品或多送）',
  })
  unorderedItems: PurchaseOrderUnorderedItemResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

class PurchaseOrderSummaryDto extends OmitType(PurchaseOrderResponseDto, [
  'items',
  'unorderedItems',
] as const) {
  @ApiProperty() itemCount: number;
}

export class PurchaseOrderListResponseDto {
  @ApiProperty({ type: [PurchaseOrderSummaryDto] })
  data: PurchaseOrderSummaryDto[];
  @ApiProperty() total: number;
}
