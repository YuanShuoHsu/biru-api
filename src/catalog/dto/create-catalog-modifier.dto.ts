import { ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  ValidateIf,
} from 'class-validator';

import {
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureEnum,
  type CupSeal,
  type CupSize,
  type ServingTemperature,
} from '../../db/schema/enums.js';
import { normalizeServingTemperatures } from '../../menus/dto/create-menu-item.dto.js';
import { CreateModifierDto } from '../../menus/dto/create-modifier.dto.js';

export class CreateCatalogModifierDto extends PickType(CreateModifierDto, [
  'displayName',
  'image',
  'priceAdjustment',
]) {
  @ApiPropertyOptional({
    description:
      '客人自備杯：每杯扣自備杯折扣（最低 0），收杯前這杯不排工作單；省略代表否',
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
}
