import { ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';

import {
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureEnum,
  spiceLevelEnum,
  type CupSeal,
  type CupSize,
  type ServingTemperature,
  type SpiceLevel,
} from '../../db/schema/enums.js';
import { normalizeServingTemperatures } from '../../menus/dto/create-menu-item.dto.js';
import { CreateModifierDto } from '../../menus/dto/create-modifier.dto.js';

const uniqueIds = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? [...new Set(value)] : value;

export class CreateCatalogModifierDto extends PickType(CreateModifierDto, [
  'displayName',
  'image',
  'priceAdjustment',
]) {
  @ApiPropertyOptional({
    description: '客人自備杯：每杯扣自備杯折扣（最低 0）；省略代表否',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  customerProvidedCup?: boolean;

  @ApiPropertyOptional({
    description: '這個選項指定的杯型；null 代表不指定',
    enum: cupSizeEnum.enumValues,
    enumName: 'CupSize',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(cupSizeEnum.enumValues)
  cupSize?: CupSize | null;

  @ApiPropertyOptional({
    description: '這個選項指定的封口；null 代表不指定',
    enum: cupSealEnum.enumValues,
    enumName: 'CupSeal',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(cupSealEnum.enumValues)
  cupSeal?: CupSeal | null;

  @ApiPropertyOptional({
    description:
      '這個選項代表的辣度，用在辣度群組；同一個群組內不能重複。null 代表不是辣度選項',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(spiceLevelEnum.enumValues)
  spiceLevel?: SpiceLevel | null;

  @ApiPropertyOptional({
    description:
      '只在品項選了這些供應溫度時可選；null 代表不限，沒有供應溫度的品項一律可選',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsEnum(servingTemperatureEnum.enumValues, { each: true })
  @Transform(normalizeServingTemperatures)
  servingTemperatures?: ServingTemperature[] | null;

  @ApiPropertyOptional({
    description:
      '要先選了其中任一個目錄客製選項才能選這個選項；只計算這個品項上有、未停售、沒被這個品項停用且符合所選溫度的選項，一個都沒有時這個選項在這個品項不可選；整組取代',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @Transform(uniqueIds)
  requiresModifierIds?: string[];

  @ApiPropertyOptional({
    description:
      '不能和這個選項一起選的目錄客製選項，雙向生效（對方不必再設定）；整組取代',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @Transform(uniqueIds)
  excludesModifierIds?: string[];
}
