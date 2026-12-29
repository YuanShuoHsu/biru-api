import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional, IsString } from 'class-validator';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  inventoryTransferStatusEnum,
  unitCodeEnum,
  type InventoryTransferStatus,
  type UnitCode,
} from '../../db/schema/inventory.js';
import {
  orderModeEnum,
  orderStatusEnum,
  type OrderMode,
  type OrderStatus,
} from '../../db/schema/orders.js';

export const LOT_TRACE_SCOPES = ['allocated', 'period'] as const;
export type LotTraceScope = (typeof LOT_TRACE_SCOPES)[number];

export const UNTRACKED_REASONS = ['oversold', 'unlimitedStock'] as const;
export type UntrackedReason = (typeof UNTRACKED_REASONS)[number];

export class IngredientLotSearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  ingredientId?: string;
}

export class LotTraceScopeQueryDto {
  @ApiPropertyOptional({
    description:
      'allocated：帳上依先到期先用扣到這批的訂單；period：放寬到這批還在店裡時用到同一食材的所有訂單',
    enum: LOT_TRACE_SCOPES,
    enumName: 'LotTraceScope',
  })
  @IsOptional()
  @IsIn(LOT_TRACE_SCOPES)
  scope?: LotTraceScope;
}

export class LotTraceQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: LOT_TRACE_SCOPES, enumName: 'LotTraceScope' })
  @IsOptional()
  @IsIn(LOT_TRACE_SCOPES)
  scope?: LotTraceScope;
}

class LotSourceDto {
  @ApiProperty() ingredientId: string;
  @ApiProperty({ type: LocalizedTextDto }) ingredientName: LocalizedText;
  @ApiProperty({ enum: unitCodeEnum.enumValues, enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty({ nullable: true, type: String })
  supplierLotNumber: string | null;
  @ApiPropertyOptional({
    description: '無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  supplierName?: string | null;
  @ApiProperty({
    description: '到期日（YYYY-MM-DD，台灣日期）',
    nullable: true,
    type: String,
  })
  expiresOn: string | null;
  @ApiProperty({ description: '到貨、製作或入帳時間' }) receivedAt: Date;
  @ApiProperty({ nullable: true, type: String })
  productionBatchId: string | null;
  @ApiProperty({
    description: '從哪間門市調撥來的；不是調撥來的為 null',
    nullable: true,
    type: String,
  })
  transferredFrom: string | null;
}

export class IngredientLotEntryDto extends LotSourceDto {
  @ApiProperty({ description: '入庫異動的 id' }) id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;
  @ApiProperty() organizationSlug: string;
  @ApiProperty({
    description:
      '用來追查與停用的批次；進貨全部補足先前不足的庫存時沒有建批，為 null',
    nullable: true,
    type: String,
  })
  lotId: string | null;
  @ApiProperty({ description: '入庫的量（基準單位）' }) quantity: string;
  @ApiProperty({ description: '可用的剩餘量（基準單位）' }) remaining: string;
  @ApiProperty({ description: '停用中的量（基準單位）' }) heldQuantity: string;
}

export class IngredientLotEntryListDto {
  @ApiProperty({ type: [IngredientLotEntryDto] }) data: IngredientLotEntryDto[];
  @ApiProperty() total: number;
}

export class TracedLotDto extends LotSourceDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '是否為自製食材：用到這批食材做出來的半成品' })
  derived: boolean;
  @ApiProperty({ description: '入庫的量（基準單位）' }) quantity: string;
  @ApiProperty({ description: '可用的剩餘量（基準單位）' }) remaining: string;
  @ApiProperty({ nullable: true, type: String }) heldQuantity: string | null;
  @ApiProperty({ nullable: true, type: Date }) heldAt: Date | null;
  @ApiProperty({ description: '入帳時間' }) createdAt: Date;
}

export class UntrackedIngredientDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty({
    description:
      'unlimitedStock：設為不計庫存，沒有扣料紀錄；oversold：帳上庫存不足，有一部分對不到批次',
    enum: UNTRACKED_REASONS,
    enumName: 'UntrackedReason',
  })
  reason: UntrackedReason;
}

export class TracedOrderItemDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() orderQuantity: number;
}

export class TracedOrderIngredientDto {
  @ApiProperty() ingredientId: string;
  @ApiProperty({ description: '帳上從這批扣的量（基準單位），已扣除退回的量' })
  quantity: string;
}

export class TracedOrderDto {
  @ApiProperty() id: string;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ nullable: true, type: String })
  confirmationNumber: string | null;
  @ApiProperty() orderDate: Date;
  @ApiProperty({ enum: orderStatusEnum.enumValues, enumName: 'OrderStatus' })
  orderStatus: OrderStatus;
  @ApiProperty({ enum: orderModeEnum.enumValues, enumName: 'OrderMode' })
  mode: OrderMode;
  @ApiProperty({
    description: '帳上從這批扣的食材；只因為期間相同而列出的訂單為空陣列',
    type: [TracedOrderIngredientDto],
  })
  allocations: TracedOrderIngredientDto[];
  @ApiProperty({
    description:
      '依現在的食譜可能用到的品項；食譜已改而對不到時列出整筆訂單的品項',
    type: [TracedOrderItemDto],
  })
  items: TracedOrderItemDto[];
}

export class LotTransferDto {
  @ApiProperty() transferId: string;
  @ApiProperty() itemId: string;
  @ApiProperty() organizationId: string;
  @ApiProperty({ description: '調入的門市' }) organizationName: string;
  @ApiProperty({ type: LocalizedTextDto }) ingredientName: LocalizedText;
  @ApiProperty({ enum: unitCodeEnum.enumValues, enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty({ description: '調出的量（基準單位），已扣除退回的量' })
  quantity: string;
  @ApiProperty() sentAt: Date;
  @ApiProperty({
    enum: inventoryTransferStatusEnum.enumValues,
    enumName: 'InventoryTransferStatus',
  })
  status: InventoryTransferStatus;
}

export class LotTraceResponseDto {
  @ApiProperty({
    description: '同一批的所有批次，以及用它做出來的自製食材批次',
    type: [TracedLotDto],
  })
  lots: TracedLotDto[];
  @ApiProperty({
    description: '這些批次調撥到哪些門市；那邊用在哪些訂單要到該門市查',
    type: [LotTransferDto],
  })
  transfers: LotTransferDto[];
  @ApiProperty({
    description: '沒有扣料紀錄、因此查不到訂單的食材',
    type: [UntrackedIngredientDto],
  })
  untrackedIngredients: UntrackedIngredientDto[];
  @ApiProperty({ type: [TracedOrderDto] }) data: TracedOrderDto[];
  @ApiProperty() total: number;
}

export class OrderLotDto extends TracedLotDto {
  @ApiProperty({
    description: '這筆訂單用掉的量（基準單位）；自製食材的原料批次為 null',
    nullable: true,
    type: String,
  })
  usedQuantity: string | null;
  @ApiProperty({
    description: '這批是哪個自製食材批次的原料；直接用在訂單時為 null',
    nullable: true,
    type: String,
  })
  usedInLotId: string | null;
  @ApiProperty({ description: '可能用到這批的訂單品項 id', type: [String] })
  orderItemIds: string[];
}

export class OrderLotTraceResponseDto {
  @ApiProperty({ type: [OrderLotDto] }) lots: OrderLotDto[];
  @ApiProperty({ type: [UntrackedIngredientDto] })
  untrackedIngredients: UntrackedIngredientDto[];
}
