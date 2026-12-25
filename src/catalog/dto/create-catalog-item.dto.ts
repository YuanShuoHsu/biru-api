import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumberString,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  IsCompleteLocalizedText,
  IsLocalizedText,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { emptyLocalizedTextToNull } from '../../common/utils/localized-text.js';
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
import type { NutritionInformation } from '../../db/schema/menus.js';
import { PriceSpecificationDto } from '../../menus/dto/create-offer.dto.js';
import { NutritionInformationDto } from '../../menus/dto/nutrition-information.dto.js';

import {
  CATALOG_MEDIA_DESCRIPTION,
  CatalogMediaDto,
  MAX_CATALOG_MEDIA,
} from './catalog-media.dto.js';
import { DrinkFactsDto, IngredientOriginsDto } from './drink-facts.dto.js';

const servingTemperatureOrder = (value: ServingTemperature) => {
  const index = servingTemperatureEnum.enumValues.indexOf(value);

  return index === -1 ? Infinity : index;
};

// 去重並依 enum 順序排序，同一組溫度在 DB 只有一種寫法；非法值保留給 @IsEnum 擋
export const normalizeServingTemperatures = ({
  value,
}: {
  value: unknown;
}): unknown =>
  Array.isArray(value)
    ? [...new Set(value)].sort(
        (a, b) =>
          servingTemperatureOrder(a as ServingTemperature) -
          servingTemperatureOrder(b as ServingTemperature),
      )
    : value;

export class CatalogItemAddOnDto {
  @ApiPropertyOptional({
    description: '加購的目錄品項 id；與 catalogSectionId 擇一',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  catalogItemId?: string;

  @ApiPropertyOptional({
    description: '加購的目錄分類 id；與 catalogItemId 擇一',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  catalogSectionId?: string;

  @ApiPropertyOptional({
    description:
      '加購價；null 為原價。省略時保留這個加購目標已設定的加購價，新的加購目標則為原價',
    example: '30.00',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  price?: string | null;
}

export class CreateCatalogItemDto {
  @ApiProperty({
    type: LocalizedTextDto,
    example: { 'zh-TW': '拿鐵', en: 'Latte' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiPropertyOptional({ type: LocalizedTextDto, nullable: true })
  @IsOptional()
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @Transform(({ value }: { value: unknown }) => emptyLocalizedTextToNull(value))
  description?: LocalizedText | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  image?: string | null;

  @ApiPropertyOptional({
    description: CATALOG_MEDIA_DESCRIPTION,
    maxItems: MAX_CATALOG_MEDIA,
    type: [CatalogMediaDto],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(MAX_CATALOG_MEDIA)
  @ArrayUnique(({ image }: CatalogMediaDto) => image)
  @ValidateNested({ each: true })
  @Type(() => CatalogMediaDto)
  media?: CatalogMediaDto[];

  @ApiPropertyOptional({ enum: restrictedDietEnum.enumValues, isArray: true })
  @IsOptional()
  @IsArray()
  @IsEnum(restrictedDietEnum.enumValues, { each: true })
  suitableForDiet?: RestrictedDiet[];

  @ApiPropertyOptional({
    description: '可供應的飲品溫度；省略代表不適用',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsEnum(servingTemperatureEnum.enumValues, { each: true })
  @Transform(normalizeServingTemperatures)
  servingTemperatures?: ServingTemperature[];

  @ApiPropertyOptional({
    description: '推薦的溫度細項；須屬於可供應的冷熱，否則存 null',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(servingTemperatureLevelEnum.enumValues)
  recommendedServingTemperatureLevel?: ServingTemperatureLevel | null;

  @ApiPropertyOptional({
    description: '甜度：不適用、固定、可調；省略代表不適用',
    enum: sweetnessEnum.enumValues,
    enumName: 'Sweetness',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(sweetnessEnum.enumValues)
  sweetness?: Sweetness;

  @ApiPropertyOptional({
    description:
      '甜度固定時的等級；sweetness 為 Fixed 時必填，其他情況一律存 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(sweetnessLevelEnum.enumValues)
  fixedSweetnessLevel?: SweetnessLevel | null;

  @ApiPropertyOptional({
    description:
      '推薦的甜度；僅 sweetness 為 Adjustable 時可設，其他情況一律存 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(sweetnessLevelEnum.enumValues)
  recommendedSweetnessLevel?: SweetnessLevel | null;

  @ApiPropertyOptional({ type: NutritionInformationDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NutritionInformationDto)
  nutrition?: NutritionInformation;

  @ApiPropertyOptional({
    description:
      '飲品各杯型的整杯咖啡因、糖量與熱量最高值（全糖、去冰、含加料）；整組取代，空陣列為清除',
    type: [DrinkFactsDto],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayUnique(({ cupSize }: DrinkFactsDto) => cupSize)
  @ValidateNested({ each: true })
  @Type(() => DrinkFactsDto)
  drinkFacts?: DrinkFactsDto[];

  @ApiPropertyOptional({
    description: '茶、咖啡原料的原產地；整組取代，不含茶和咖啡時為 null',
    nullable: true,
    type: IngredientOriginsDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => IngredientOriginsDto)
  ingredientOrigins?: IngredientOriginsDto | null;

  @ApiPropertyOptional({
    description:
      '推薦的辣度，須是品項連結的選項群組裡某個選項的辣度；只在點餐時標示，不自動帶入。不能與 fixedSpiceLevel 同時有值',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(spiceLevelEnum.enumValues)
  recommendedSpiceLevel?: SpiceLevel | null;

  @ApiPropertyOptional({
    description:
      '不能調辣度的辣味品項的辣度；有值時品項不能連結有辣度選項的群組。不能與 recommendedSpiceLevel 同時有值',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(spiceLevelEnum.enumValues)
  fixedSpiceLevel?: SpiceLevel | null;

  @ApiPropertyOptional({
    description: '建議售價；門市沒有自訂售價時使用',
    example: '150.00',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  suggestedPrice?: string | null;

  @ApiPropertyOptional({
    description: '品牌促銷價；只套用在跟隨品牌售價的門市',
    type: PriceSpecificationDto,
    nullable: true,
  })
  @IsOptional()
  @Type(() => PriceSpecificationDto)
  @ValidateNested()
  priceSpecification?: PriceSpecificationDto | null;

  @ApiPropertyOptional({ description: '停止供應，所有門市一起下架' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  discontinued?: boolean;

  @ApiPropertyOptional({
    description: '在這個品項停用的目錄客製選項 id；整組取代',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value) ? [...new Set(value)] : value,
  )
  excludedModifierIds?: string[];

  @ApiPropertyOptional({
    description: '這個品項連結的目錄選項群組 id，依陣列順序排列；整組取代',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  modifierGroupIds?: string[];

  @ApiPropertyOptional({
    description: '這個品項的加購目標，依陣列順序排列；整組取代',
    type: [CatalogItemAddOnDto],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique(({ catalogItemId, catalogSectionId }: CatalogItemAddOnDto) =>
    JSON.stringify([catalogItemId, catalogSectionId]),
  )
  @ValidateNested({ each: true })
  @Type(() => CatalogItemAddOnDto)
  addOns?: CatalogItemAddOnDto[];
}

export class CreateStoreCatalogItemDto extends CreateCatalogItemDto {
  @ApiProperty({ description: '品項的目錄分類 id：品牌分類或本店獨家分類' })
  @IsString()
  @IsNotEmpty()
  catalogSectionId: string;
}
