import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { spiceLevelEnum, type SpiceLevel } from '../../db/schema/enums.js';
import { PriceSpecificationDto } from '../../menus/dto/create-offer.dto.js';
import { CreateMenuItemDto } from '../../menus/dto/create-menu-item.dto.js';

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

export class CreateCatalogItemDto extends PickType(CreateMenuItemDto, [
  'name',
  'description',
  'image',
  'suitableForDiet',
  'servingTemperatures',
  'recommendedServingTemperatureLevel',
  'sweetness',
  'fixedSweetnessLevel',
  'recommendedSweetnessLevel',
  'nutrition',
]) {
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
