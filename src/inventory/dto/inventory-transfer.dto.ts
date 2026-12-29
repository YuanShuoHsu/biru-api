import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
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
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { trim } from '../../common/utils/trim.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  inventoryTransferStatusEnum,
  transferShortageReasonEnum,
  unitCodeEnum,
  type InventoryTransferStatus,
  type TransferShortageReason,
  type UnitCode,
} from '../../db/schema/inventory.js';

import { IngredientShortfallDto } from './inventory-transaction-response.dto.js';

export const INVENTORY_TRANSFER_DIRECTIONS = ['in', 'out'] as const;
export type InventoryTransferDirection =
  (typeof INVENTORY_TRANSFER_DIRECTIONS)[number];

class CreateInventoryTransferItemDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  ingredientId: string;

  @ApiPropertyOptional({
    description:
      '調出的批次；省略時依先到期先出扣批次。指定時數量不能超過這批剩下的量',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  lotId?: string;

  @ApiPropertyOptional({
    example: '2',
    description:
      '調出的包裝數，依食材的包裝規格換算成庫存數量；與 quantity 擇一',
  })
  @IsOptional()
  @Matches(/^(?=.*[1-9])\d{1,6}(\.\d{1,3})?$/)
  @IsNumberString()
  packages?: string;

  @ApiPropertyOptional({
    example: '2000.000',
    description: '調出的數量，單位為食材的 unitCode；與 packages 擇一',
  })
  @IsOptional()
  @Matches(/^(?=.*[1-9])\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  quantity?: string;
}

export class CreateInventoryTransferDto {
  @ApiProperty({ description: '調入的門市' })
  @IsString()
  @IsNotEmpty()
  toOrganizationId: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({ type: [CreateInventoryTransferItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique((item: CreateInventoryTransferItemDto) =>
    JSON.stringify([item.ingredientId, item.lotId]),
  )
  @ValidateNested({ each: true })
  @Type(() => CreateInventoryTransferItemDto)
  items: CreateInventoryTransferItemDto[];
}

class ReceiveInventoryTransferItemDto {
  @ApiProperty({ description: '調撥單品項的 id' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiPropertyOptional({
    description: '收進自己門市的哪項食材；實收為 0 時可省略',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  ingredientId?: string;

  @ApiProperty({ example: '2000.000', description: '實收量，不能超過調出量' })
  @Matches(/^\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  receivedQuantity: string;

  @ApiPropertyOptional({
    description:
      '實收少於調出時必填。notSent：東西還在調出門市，退回它的庫存；damaged：途中損壞，記為調出門市的報廢',
    enum: transferShortageReasonEnum.enumValues,
    enumName: 'TransferShortageReason',
  })
  @IsOptional()
  @IsIn(transferShortageReasonEnum.enumValues)
  shortageReason?: TransferShortageReason;
}

export class ReceiveInventoryTransferDto {
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({
    description: '調撥單的每個品項都要有',
    type: [ReceiveInventoryTransferItemDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique((item: ReceiveInventoryTransferItemDto) => item.id)
  @ValidateNested({ each: true })
  @Type(() => ReceiveInventoryTransferItemDto)
  items: ReceiveInventoryTransferItemDto[];
}

export const INVENTORY_TRANSFER_STRING_FILTER_FIELDS = [
  'storeName',
  'note',
] as const;
export const INVENTORY_TRANSFER_DATE_FILTER_FIELDS = [
  'sentAt',
  'receivedAt',
] as const;
export const INVENTORY_TRANSFER_ENUM_FILTER_FIELDS = [
  'direction',
  'status',
] as const;
export const INVENTORY_TRANSFER_NUMBER_FILTER_FIELDS = [
  'itemCount',
  'totalCost',
] as const;
const INVENTORY_TRANSFER_FIELDS = [
  ...INVENTORY_TRANSFER_STRING_FILTER_FIELDS,
  ...INVENTORY_TRANSFER_DATE_FILTER_FIELDS,
  ...INVENTORY_TRANSFER_ENUM_FILTER_FIELDS,
  ...INVENTORY_TRANSFER_NUMBER_FILTER_FIELDS,
] as const;
type InventoryTransferField = (typeof INVENTORY_TRANSFER_FIELDS)[number];

export class InventoryTransferPaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: INVENTORY_TRANSFER_FIELDS,
    enumName: 'InventoryTransferFilterField',
  })
  @IsOptional()
  @IsIn(INVENTORY_TRANSFER_FIELDS)
  filterField?: InventoryTransferField;

  @ApiPropertyOptional({
    enum: INVENTORY_TRANSFER_FIELDS,
    enumName: 'InventoryTransferSortField',
  })
  @IsOptional()
  @IsIn(INVENTORY_TRANSFER_FIELDS)
  sortBy?: InventoryTransferField;
}

export class InventoryTransferStoreDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
}

class InventoryTransferLotDto {
  @ApiProperty({ nullable: true, type: String })
  supplierLotNumber: string | null;
  @ApiProperty({
    description: '到期日（YYYY-MM-DD，台灣日期）',
    nullable: true,
    type: String,
  })
  expiresOn: string | null;
  @ApiProperty({ nullable: true, type: Date }) openedAt: Date | null;
  @ApiProperty({ description: '從這批調出的量（基準單位）' }) quantity: string;
  @ApiProperty({
    description: '調出門市是否已停用這批；點收後會一併停用',
  })
  held: boolean;
}

export class SuggestedIngredientDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
}

class InventoryTransferItemDto {
  @ApiProperty() id: string;
  @ApiProperty({
    description: '調出時的食材名稱',
    type: LocalizedTextDto,
  })
  ingredientName: LocalizedText;
  @ApiProperty({ enum: unitCodeEnum.enumValues, enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty({
    description:
      '自己門市的食材：調出單為調出的食材，調入單為收進的食材；還沒點收或食材已刪除時為 null',
    nullable: true,
    type: String,
  })
  ingredientId: string | null;
  @ApiProperty({
    description:
      '調入單還沒點收時建議收進的食材：上次收進的，或同名稱、同單位的；沒有則為 null',
    nullable: true,
    type: SuggestedIngredientDto,
  })
  suggestedIngredient: SuggestedIngredientDto | null;
  @ApiProperty({ description: '調出量（基準單位）' }) quantity: string;
  @ApiProperty({
    description: '實收量（基準單位）；還沒點收時為 null',
    nullable: true,
    type: String,
  })
  receivedQuantity: string | null;
  @ApiProperty({
    enum: transferShortageReasonEnum.enumValues,
    enumName: 'TransferShortageReason',
    nullable: true,
  })
  shortageReason: TransferShortageReason | null;
  @ApiPropertyOptional({
    description:
      '依批次進價計算的成本，點收後改為實收量的成本；有未定價的批次時為 null；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  cost?: string | null;
  @ApiProperty({
    description: '調出時扣到的批次；帳上不夠扣的部分沒有批次',
    type: [InventoryTransferLotDto],
  })
  lots: InventoryTransferLotDto[];
}

export class InventoryTransferResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({
    enum: INVENTORY_TRANSFER_DIRECTIONS,
    enumName: 'InventoryTransferDirection',
  })
  direction: InventoryTransferDirection;
  @ApiProperty({
    enum: inventoryTransferStatusEnum.enumValues,
    enumName: 'InventoryTransferStatus',
  })
  status: InventoryTransferStatus;
  @ApiProperty({ description: '對方門市' }) storeName: string;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ nullable: true, type: String }) receivedNote: string | null;
  @ApiProperty() sentAt: Date;
  @ApiProperty({ nullable: true, type: String }) sentByName: string | null;
  @ApiPropertyOptional({
    description: '只有調出門市看得到',
    nullable: true,
    type: String,
  })
  sentByEmail?: string | null;
  @ApiProperty({ nullable: true, type: Date }) receivedAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) receivedByName: string | null;
  @ApiPropertyOptional({
    description: '只有調入門市看得到',
    nullable: true,
    type: String,
  })
  receivedByEmail?: string | null;
  @ApiProperty({ nullable: true, type: Date }) cancelledAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) cancelledByName: string | null;
  @ApiPropertyOptional({
    description: '只有調出門市看得到',
    nullable: true,
    type: String,
  })
  cancelledByEmail?: string | null;
  @ApiPropertyOptional({
    description:
      '各品項成本合計；有未定價的品項時為 null；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  totalCost?: string | null;
  @ApiProperty({ type: [InventoryTransferItemDto] })
  items: InventoryTransferItemDto[];
}

export class CreatedInventoryTransferResponseDto extends InventoryTransferResponseDto {
  @ApiProperty({ type: [IngredientShortfallDto] })
  shortfalls: IngredientShortfallDto[];
}

class InventoryTransferSummaryDto extends OmitType(
  InventoryTransferResponseDto,
  [
    'items',
    'cancelledByEmail',
    'cancelledByName',
    'receivedByEmail',
    'receivedByName',
    'sentByEmail',
    'sentByName',
  ] as const,
) {
  @ApiProperty() itemCount: number;
}

export class InventoryTransferListResponseDto {
  @ApiProperty({ type: [InventoryTransferSummaryDto] })
  data: InventoryTransferSummaryDto[];
  @ApiProperty() total: number;
  @ApiProperty({ description: '等這間門市點收的調撥單數，不受篩選影響' })
  awaitingReceipt: number;
}
