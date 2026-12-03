import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import type { UnitCode } from '../../db/schema/inventory.js';

export class IngredientPriceHistoryResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '一個包裝的價錢' }) price: string;
  @ApiProperty() priceCurrency: string;
  @ApiProperty({ nullable: true, type: String })
  packageQuantity: string | null;
  @ApiProperty({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    nullable: true,
  })
  packageUnitCode: UnitCode | null;
  @ApiProperty({
    description: '一個包裝換算為基準單位的量',
    nullable: true,
    type: Number,
  })
  packageBaseQuantity: number | null;
  @ApiProperty({ description: '每基準單位價格', nullable: true, type: Number })
  unitPrice: number | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  supplierId: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  supplierName: string | null;
  @ApiProperty({
    description: '改報價的時間；遷移前的報價查不到異動紀錄時為食材建立時間',
  })
  createdAt: Date;
  @ApiProperty({
    description: '改報價的使用者；遷移前的報價取自異動紀錄，查不到時為 null',
    nullable: true,
    type: String,
  })
  createdBy: string | null;
  @ApiProperty({ nullable: true, type: String })
  createdByName: string | null;
  @ApiProperty({ nullable: true, type: String })
  createdByEmail: string | null;
}

export class IngredientPriceHistoryListResponseDto {
  @ApiProperty({ type: [IngredientPriceHistoryResponseDto] })
  data: IngredientPriceHistoryResponseDto[];
  @ApiProperty() total: number;
}
