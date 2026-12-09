import { ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PriceSpecificationDto } from '../../menus/dto/create-offer.dto.js';
import { CreateMenuItemDto } from '../../menus/dto/create-menu-item.dto.js';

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
  @IsOptional()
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
  modifierGroupIds?: string[];
}
