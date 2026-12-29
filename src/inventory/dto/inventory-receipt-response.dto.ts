import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import type { UnitCode } from '../../db/schema/inventory.js';
import { IngredientResponseDto } from './ingredient-response.dto.js';
import { InventoryTransactionResponseDto } from './inventory-transaction-response.dto.js';

class InventoryReceiptTransactionDto extends InventoryTransactionResponseDto {
  @ApiProperty({ type: LocalizedTextDto }) ingredientName: LocalizedText;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiPropertyOptional({
    description:
      '數量乘進價，四捨五入到小數兩位；未定價時為 null；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  subtotal?: string | null;
}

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
  @ApiPropertyOptional({
    description: '對照的採購單；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  purchaseOrderId?: string | null;
  @ApiPropertyOptional({
    description: '所屬的供應商帳單；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  supplierBillId?: string | null;
  @ApiPropertyOptional({
    description:
      '供應商會開統一發票，但這張進貨單還沒登記發票；無 purchasing 權限時不回傳',
  })
  invoiceMissing?: boolean;
  @ApiProperty() receivedAt: Date;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiPropertyOptional({
    description: '點收人',
    nullable: true,
    type: String,
  })
  createdBy: string | null;
  @ApiProperty({ nullable: true, type: String })
  createdByName: string | null;
  @ApiProperty({ nullable: true, type: String })
  createdByEmail: string | null;
  @ApiPropertyOptional({
    description:
      '各項數量乘進價、先四捨五入到小數兩位再相加；有未定價的品項時為 null；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  totalCost?: string | null;
  @ApiProperty({ type: [InventoryReceiptTransactionDto] })
  inventoryTransactions: InventoryReceiptTransactionDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

class InventoryReceiptSummaryDto extends OmitType(InventoryReceiptResponseDto, [
  'inventoryTransactions',
  'createdByName',
  'createdByEmail',
] as const) {
  @ApiProperty() itemCount: number;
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
