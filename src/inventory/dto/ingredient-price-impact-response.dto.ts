import { ApiProperty } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

class IngredientPriceImpactItemDto {
  @ApiProperty({ enum: ['menuItem', 'modifier'] })
  type: 'menuItem' | 'modifier';
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty() menuId: string;
  @ApiProperty({ type: LocalizedTextDto }) menuName: LocalizedText;
  @ApiProperty({
    description: '含稅售價：品項取最早的 offer 價格，選項取加價',
    nullable: true,
    type: Number,
  })
  price: number | null;
  @ApiProperty({
    description: '變動前的未稅配方成本；沒有前一筆報價或有未定價食材時為 null',
    nullable: true,
    type: Number,
  })
  costBefore: number | null;
  @ApiProperty({
    description: '變動後的未稅配方成本；有未定價食材時為 null',
    nullable: true,
    type: Number,
  })
  costAfter: number | null;
  @ApiProperty({
    description: '未稅成本 ÷ 未稅售價',
    nullable: true,
    type: Number,
  })
  costRateBefore: number | null;
  @ApiProperty({ nullable: true, type: Number }) costRateAfter: number | null;
}

export class IngredientPriceImpactResponseDto {
  @ApiProperty() historyId: string;
  @ApiProperty({ nullable: true, type: String })
  previousHistoryId: string | null;
  @ApiProperty() currency: string;
  @ApiProperty({
    description: '前一筆報價的每基準單位價格',
    nullable: true,
    type: Number,
  })
  unitPriceBefore: number | null;
  @ApiProperty({
    description: '這筆報價的每基準單位價格',
    nullable: true,
    type: Number,
  })
  unitPriceAfter: number | null;
  @ApiProperty({ nullable: true, type: Number }) changeRate: number | null;
  @ApiProperty({ type: [IngredientPriceImpactItemDto] })
  items: IngredientPriceImpactItemDto[];
}
