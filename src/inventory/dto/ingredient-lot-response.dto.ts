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
  @ApiProperty({ nullable: true, type: String }) receiptId: string | null;
  @ApiProperty({ nullable: true, type: String })
  productionBatchId: string | null;
  @ApiProperty({ nullable: true, type: Date }) openedAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) openedBy: string | null;
  @ApiProperty({ nullable: true, type: String }) openedByName: string | null;
  @ApiProperty({ nullable: true, type: String }) openedByEmail: string | null;
  @ApiProperty() createdAt: Date;
}
