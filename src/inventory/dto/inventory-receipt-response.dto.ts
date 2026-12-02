import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';

import { IngredientResponseDto } from './ingredient-response.dto.js';
import { InventoryTransactionResponseDto } from './inventory-transaction-response.dto.js';

export class InventoryReceiptResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiPropertyOptional({
    description: '無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  supplierId?: string | null;
  @ApiPropertyOptional({
    description: '無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  supplierName?: string | null;
  @ApiProperty() receivedAt: Date;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiPropertyOptional({
    description: '點收人',
    nullable: true,
    type: String,
  })
  createdBy: string | null;
  @ApiProperty({ type: [InventoryTransactionResponseDto] })
  inventoryTransactions: InventoryTransactionResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class InventoryReceiptSummaryDto extends OmitType(
  InventoryReceiptResponseDto,
  ['inventoryTransactions'] as const,
) {
  @ApiProperty() itemCount: number;
  @ApiPropertyOptional({
    description:
      '各項數量乘進價的合計；有未定價的品項時為 null；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  totalCost?: string | null;
}

export class InventoryReceiptListResponseDto {
  @ApiProperty({ type: [InventoryReceiptSummaryDto] })
  data: InventoryReceiptSummaryDto[];
  @ApiProperty() total: number;
}

export class InventoryReceiptSuggestionDto extends PickType(
  IngredientResponseDto,
  [
    'id',
    'name',
    'unitCode',
    'inventoryLevel',
    'inventoryLevelUnitText',
    'lowStockThreshold',
    'packageQuantity',
    'packageUnitCode',
    'packageBaseQuantity',
    'unitPrice',
  ] as const,
) {}
