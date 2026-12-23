import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { MAX_ORDER_ITEM_OPTIONS } from '../../common/constants/order-item.js';

import { CreateCatalogModifierGroupDto } from './create-catalog-modifier-group.dto.js';

export class CatalogItemComboChoiceDto {
  @ApiPropertyOptional({
    description: '可選的目錄品項 id；與 catalogSectionId 擇一',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  catalogItemId?: string;

  @ApiPropertyOptional({
    description: '可選的目錄分類 id；與 catalogItemId 擇一',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  catalogSectionId?: string;

  @ApiPropertyOptional({
    description: '指定的加價，優先於 includedPrice；省略或 null 為依群組計算',
    example: '20.00',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  priceAdjustment?: string | null;
}

export class CreateCatalogItemComboGroupDto extends PickType(
  CreateCatalogModifierGroupDto,
  ['displayName'],
) {
  @ApiPropertyOptional({
    default: 1,
    description: `最少選擇數量；0 代表可不選。一份套餐各群組選的品項加上加購最多 ${MAX_ORDER_ITEM_OPTIONS} 個，超過就無法下單`,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(MAX_ORDER_ITEM_OPTIONS)
  minSelectionCount?: number;

  @ApiPropertyOptional({ default: 1, description: '最多選擇數量' })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_ORDER_ITEM_OPTIONS)
  maxSelectionCount?: number;

  @ApiPropertyOptional({
    description:
      '套餐價已含的單點價；選到單點價更高的品項時補差額，null 為不補',
    example: '90.00',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  includedPrice?: string | null;

  @ApiProperty({
    description: '這個群組可選的品項與分類，依陣列順序排列；整組取代',
    type: [CatalogItemComboChoiceDto],
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ArrayUnique(
    ({ catalogItemId, catalogSectionId }: CatalogItemComboChoiceDto) =>
      JSON.stringify([catalogItemId, catalogSectionId]),
  )
  @ValidateNested({ each: true })
  @Type(() => CatalogItemComboChoiceDto)
  choices: CatalogItemComboChoiceDto[];
}
