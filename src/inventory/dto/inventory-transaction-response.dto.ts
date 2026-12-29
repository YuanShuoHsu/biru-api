import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  type UnitCode,
  type WasteReason,
  wasteReasonEnum,
} from '../../db/schema/inventory.js';

export const INVENTORY_TRANSACTION_REASONS = [
  'count',
  'consume',
  'restore',
  'batch',
  'waste',
  'receive',
  'hold',
  'release',
  'transferOut',
  'transferIn',
  'transferReturn',
] as const;

export type InventoryTransactionReason =
  (typeof INVENTORY_TRANSACTION_REASONS)[number];

export class InventoryTransactionResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() ingredientId: string;
  @ApiProperty() organizationId: string;
  @ApiProperty({ description: '帶正負的異動量' }) quantity: string;
  @ApiProperty({ description: '這筆異動之後的帳上結存' }) balance: string;
  @ApiProperty({
    enum: INVENTORY_TRANSACTION_REASONS,
    enumName: 'InventoryTransactionReason',
  })
  reason: InventoryTransactionReason;
  @ApiPropertyOptional({ description: '無 purchasing 權限時不回傳' })
  unitCost?: string | null;
  @ApiPropertyOptional({ description: '同一次製作批次的異動共用' })
  productionBatchId: string | null;
  @ApiPropertyOptional({
    enum: wasteReasonEnum.enumValues,
    enumName: 'WasteReason',
    nullable: true,
  })
  wasteReason: WasteReason | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  wasteBatchId: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  wasteMenuItemId: string | null;
  @ApiPropertyOptional({ nullable: true, type: Number })
  wasteServings: number | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  receiptId: string | null;
  @ApiPropertyOptional({
    description: '門市間調撥的品項；報廢時表示途中損壞',
    nullable: true,
    type: String,
  })
  transferItemId: string | null;
  @ApiPropertyOptional({
    description: '門市間調撥的調撥單；只有食材的庫存進出會回傳',
    nullable: true,
    type: String,
  })
  transferId?: string | null;
  @ApiProperty({ description: '停用或解除停用一批食材造成的異動' })
  lotHold: boolean;
  @ApiPropertyOptional({
    description: '點收時依包裝填寫的供應商批號',
    nullable: true,
    type: String,
  })
  supplierLotNumber: string | null;
  @ApiPropertyOptional() orderId: string | null;
  @ApiPropertyOptional({
    description: '訂單編號',
    nullable: true,
    type: String,
  })
  confirmationNumber: string | null;
  @ApiPropertyOptional({ description: '取餐號碼，每天從 1 重編' })
  orderNumber: string | null;
  @ApiPropertyOptional() note: string | null;
  @ApiProperty({
    description: '新增食材時填的期初庫存；庫存報表把它算進期初，不算調整',
  })
  openingStock: boolean;
  @ApiPropertyOptional({
    description: '登記這筆異動的使用者；訂單扣料與還原沒有操作者',
    nullable: true,
    type: String,
  })
  createdBy: string | null;
  @ApiPropertyOptional({
    description: '只有食材的庫存進出會回傳；沒有操作者或帳號已刪除時為 null',
    nullable: true,
    type: String,
  })
  createdByName?: string | null;
  @ApiPropertyOptional({
    description: '只有食材的庫存進出會回傳；沒有操作者或帳號已刪除時為 null',
    nullable: true,
    type: String,
  })
  createdByEmail?: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class IngredientShortfallDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty({ description: '這次操作中帳上不夠扣的量（基準單位）' })
  shortfall: string;
}

export class InventoryTransactionWithShortfallsResponseDto extends InventoryTransactionResponseDto {
  @ApiProperty({ type: [IngredientShortfallDto] })
  shortfalls: IngredientShortfallDto[];
}

export class InventoryTransactionListResponseDto {
  @ApiProperty({ type: [InventoryTransactionResponseDto] })
  data: InventoryTransactionResponseDto[];
  @ApiProperty() total: number;
}
