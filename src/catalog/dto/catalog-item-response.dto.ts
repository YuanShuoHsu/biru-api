import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  restrictedDietEnum,
  servingTemperatureEnum,
  servingTemperatureLevelEnum,
  spiceLevelEnum,
  sweetnessEnum,
  sweetnessLevelEnum,
  type LocalizedText,
  type RestrictedDiet,
  type ServingTemperature,
  type ServingTemperatureLevel,
  type SpiceLevel,
  type Sweetness,
  type SweetnessLevel,
} from '../../db/schema/enums.js';
import { PriceSpecificationDto } from '../../menus/dto/create-offer.dto.js';
import { NutritionInformationDto } from '../../menus/dto/nutrition-information.dto.js';

import { CatalogMediaResponseDto } from './catalog-media.dto.js';
import { DrinkFactsDto, IngredientOriginsDto } from './drink-facts.dto.js';

export class CatalogItemAddOnResponseDto {
  @ApiProperty({ nullable: true, type: String })
  catalogItemId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogSectionId: string | null;

  @ApiProperty({
    description: '加購價；null 為原價',
    nullable: true,
    type: String,
    example: '30.00',
  })
  price: string | null;
}

export class CatalogItemResponseDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional({ type: LocalizedTextDto, nullable: true })
  description: LocalizedText | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({
    description: '封面之後的圖片，依排列順序',
    type: [CatalogMediaResponseDto],
  })
  media: CatalogMediaResponseDto[];

  @ApiPropertyOptional({ enum: restrictedDietEnum.enumValues, isArray: true })
  suitableForDiet: RestrictedDiet[] | null;

  @ApiProperty({
    description: '可供應的飲品溫度；空陣列代表不適用',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
  })
  servingTemperatures: ServingTemperature[];

  @ApiPropertyOptional({
    description: '推薦的溫度細項；未設定為 null',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
    nullable: true,
  })
  recommendedServingTemperatureLevel: ServingTemperatureLevel | null;

  @ApiProperty({
    description: '甜度：不適用、固定、可調',
    enum: sweetnessEnum.enumValues,
    enumName: 'Sweetness',
  })
  sweetness: Sweetness;

  @ApiPropertyOptional({
    description: '甜度固定時的等級；其他情況為 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  fixedSweetnessLevel: SweetnessLevel | null;

  @ApiPropertyOptional({
    description: '推薦的甜度；僅甜度可調時可能有值',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  recommendedSweetnessLevel: SweetnessLevel | null;

  @ApiPropertyOptional({ type: NutritionInformationDto })
  nutrition: NutritionInformationDto | null;

  @ApiProperty({
    description: '飲品各杯型的整杯咖啡因、糖量與熱量最高值；空陣列為還沒填',
    type: [DrinkFactsDto],
  })
  drinkFacts: DrinkFactsDto[];

  @ApiProperty({
    description: '茶、咖啡原料的原產地；不含茶和咖啡或還沒填時為 null',
    nullable: true,
    type: IngredientOriginsDto,
  })
  ingredientOrigins: IngredientOriginsDto | null;

  @ApiProperty({ type: LocalizedTextDto })
  name: LocalizedText;

  @ApiProperty({
    description: '推薦的辣度；只在點餐時標示',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  recommendedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '不能調辣度的辣味品項的辣度',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  fixedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: 'null 為品牌品項，有值為該門市的獨家品項',
    nullable: true,
    type: String,
  })
  ownerOrganizationId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogSectionId: string | null;

  @ApiProperty({ nullable: true, type: String, example: '150.00' })
  suggestedPrice: string | null;

  @ApiProperty({ type: PriceSpecificationDto, nullable: true })
  priceSpecification: PriceSpecificationDto | null;

  @ApiProperty()
  discontinued: boolean;

  @ApiProperty({
    description: '在這個品項停用的目錄客製選項 id',
    type: [String],
  })
  excludedModifierIds: string[];

  @ApiProperty({
    description: '這個品項連結的目錄選項群組 id，依排列順序',
    type: [String],
  })
  modifierGroupIds: string[];

  @ApiProperty({
    description: '這個品項的加購目標，依排列順序',
    type: [CatalogItemAddOnResponseDto],
  })
  addOns: CatalogItemAddOnResponseDto[];

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class CatalogItemListRowDto extends CatalogItemResponseDto {
  @ApiProperty({
    description:
      '是飲品（有供應溫度），且有客人能選的杯型還沒填滿咖啡因、糖量與熱量',
  })
  drinkFactsMissing: boolean;
}

export class CatalogItemReferenceDto extends PickType(CatalogItemResponseDto, [
  'id',
  'name',
] as const) {}

export class CatalogItemReferenceListResponseDto {
  @ApiProperty({ type: [CatalogItemReferenceDto] })
  data: CatalogItemReferenceDto[];
  @ApiProperty() total: number;
}

export class CatalogItemListResponseDto {
  @ApiProperty({ type: [CatalogItemListRowDto] })
  data: CatalogItemListRowDto[];
  @ApiProperty() total: number;
}
