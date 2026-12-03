import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  purchaseOrderStatusEnum,
  type PurchaseOrderStatus,
  type UnitCode,
} from '../../db/schema/inventory.js';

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
) {}

export class PurchaseOrderQueryDto extends PickType(PaginationQueryDto, [
  'limit',
  'offset',
] as const) {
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
  @ApiProperty({ nullable: true, type: String, description: '一個包裝的量' })
  packageQuantity: string | null;
  @ApiProperty({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    nullable: true,
  })
  packageUnitCode: UnitCode | null;
  @ApiProperty({ description: '叫貨的包裝數' }) quantity: string;
  @ApiProperty({
    description: '一個包裝的價格，取自建立或修改草稿當時的食材報價',
    nullable: true,
    type: String,
  })
  unitPrice: string | null;
}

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
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

class PurchaseOrderSummaryDto extends OmitType(PurchaseOrderResponseDto, [
  'items',
] as const) {
  @ApiProperty() itemCount: number;
}

export class PurchaseOrderListResponseDto {
  @ApiProperty({ type: [PurchaseOrderSummaryDto] })
  data: PurchaseOrderSummaryDto[];
  @ApiProperty() total: number;
}
