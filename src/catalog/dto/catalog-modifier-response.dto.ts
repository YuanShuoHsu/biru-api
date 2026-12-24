import { ApiProperty } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureEnum,
  spiceLevelEnum,
  type CupSeal,
  type CupSize,
  type LocalizedText,
  type ServingTemperature,
  type SpiceLevel,
} from '../../db/schema/enums.js';

import { CatalogMediaResponseDto } from './catalog-media.dto.js';

export class CatalogModifierResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ type: LocalizedTextDto })
  displayName: LocalizedText;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({
    description: '封面之後的圖片，依排列順序',
    type: [CatalogMediaResponseDto],
  })
  media: CatalogMediaResponseDto[];

  @ApiProperty()
  catalogModifierGroupId: string;

  @ApiProperty({
    description: '建議加價；null 代表不影響價格',
    nullable: true,
    type: String,
    example: '10.00',
  })
  priceAdjustment: string | null;

  @ApiProperty({ description: '客人自備杯' })
  customerProvidedCup: boolean;

  @ApiProperty({
    description: '這個選項指定的杯型',
    enum: cupSizeEnum.enumValues,
    enumName: 'CupSize',
    nullable: true,
  })
  cupSize: CupSize | null;

  @ApiProperty({
    description: '這個選項指定的封口',
    enum: cupSealEnum.enumValues,
    enumName: 'CupSeal',
    nullable: true,
  })
  cupSeal: CupSeal | null;

  @ApiProperty({
    description: '這個選項代表的辣度；不是辣度選項時為 null',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  spiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '只在品項選了這些供應溫度時可選；null 代表不限',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
    nullable: true,
  })
  servingTemperatures: ServingTemperature[] | null;

  @ApiProperty({
    description: '要先選了其中任一個才能選這個選項的目錄客製選項 id',
    type: [String],
  })
  requiresModifierIds: string[];

  @ApiProperty({
    description:
      '這個選項設定為不能一起選的目錄客製選項 id（不含對方設定的反向條件）',
    type: [String],
  })
  excludesModifierIds: string[];

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class CatalogModifierListResponseDto {
  @ApiProperty({ type: [CatalogModifierResponseDto] })
  data: CatalogModifierResponseDto[];
  @ApiProperty() total: number;
}
