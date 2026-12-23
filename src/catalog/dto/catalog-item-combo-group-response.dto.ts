import { ApiProperty, PickType } from '@nestjs/swagger';

import { CatalogModifierGroupResponseDto } from './catalog-modifier-group-response.dto.js';

export class CatalogItemComboChoiceResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true, type: String })
  catalogItemId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogSectionId: string | null;

  @ApiProperty({
    description: '指定的加價；null 為依群組的 includedPrice 計算',
    nullable: true,
    type: String,
    example: '20.00',
  })
  priceAdjustment: string | null;
}

export class CatalogItemComboGroupResponseDto extends PickType(
  CatalogModifierGroupResponseDto,
  [
    'id',
    'displayName',
    'minSelectionCount',
    'sortOrder',
    'createdAt',
    'updatedAt',
  ],
) {
  @ApiProperty({ description: '套餐本身的目錄品項 id' })
  catalogItemId: string;

  @ApiProperty({ description: '最多選擇數量' })
  maxSelectionCount: number;

  @ApiProperty({
    description: '套餐價已含的單點價；null 為不補差額',
    nullable: true,
    type: String,
    example: '90.00',
  })
  includedPrice: string | null;

  @ApiProperty({
    description: '可選的品項與分類，依排列順序',
    type: [CatalogItemComboChoiceResponseDto],
  })
  choices: CatalogItemComboChoiceResponseDto[];
}

export class CatalogItemComboGroupListResponseDto {
  @ApiProperty({ type: [CatalogItemComboGroupResponseDto] })
  data: CatalogItemComboGroupResponseDto[];
  @ApiProperty() total: number;
}
