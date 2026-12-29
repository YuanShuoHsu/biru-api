import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class IngredientLotResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '入庫時的量（基準單位）' }) quantity: string;
  @ApiProperty({ description: '剩餘量（基準單位）' }) remaining: string;
  @ApiProperty({
    description: '到期日（YYYY-MM-DD，台灣日期）',
    nullable: true,
    type: String,
  })
  expiresOn: string | null;
  @ApiPropertyOptional({
    description: '每基準單位進價；無 purchasing 權限時不回傳',
    nullable: true,
    type: String,
  })
  unitCost?: string | null;
  @ApiProperty({
    description: '點收時依包裝填寫的供應商批號',
    nullable: true,
    type: String,
  })
  supplierLotNumber: string | null;
  @ApiProperty({
    description: '從哪間門市調撥來的；不是調撥來的為 null',
    nullable: true,
    type: String,
  })
  transferredFrom: string | null;
  @ApiProperty({
    description: '收進這批的調撥單；不是調撥來的為 null',
    nullable: true,
    type: String,
  })
  transferId: string | null;
  @ApiProperty({
    description: '停用時間；未停用為 null',
    nullable: true,
    type: Date,
  })
  heldAt: Date | null;
  @ApiProperty({
    description: '停用中的量（基準單位），不計入 remaining 與可用庫存',
    nullable: true,
    type: String,
  })
  heldQuantity: string | null;
  @ApiProperty({ nullable: true, type: String }) holdReason: string | null;
  @ApiProperty({ nullable: true, type: String }) heldBy: string | null;
  @ApiProperty({ nullable: true, type: String }) heldByName: string | null;
  @ApiProperty({ nullable: true, type: String }) heldByEmail: string | null;
  @ApiProperty({ nullable: true, type: String }) receiptId: string | null;
  @ApiProperty({ nullable: true, type: String })
  productionBatchId: string | null;
  @ApiProperty({ nullable: true, type: Date }) openedAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) openedBy: string | null;
  @ApiProperty({ nullable: true, type: String }) openedByName: string | null;
  @ApiProperty({ nullable: true, type: String }) openedByEmail: string | null;
  @ApiProperty() createdAt: Date;
}
