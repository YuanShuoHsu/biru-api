import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsString,
  ValidateNested,
} from 'class-validator';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureEnum,
  type CupSeal,
  type CupSize,
  type LocalizedText,
  type ServingTemperature,
} from '../../db/schema/enums.js';
import { packagingKey } from '../takeaway-packaging.js';

export class TakeawayPackagingItemDto {
  @ApiProperty({
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
  })
  @IsEnum(servingTemperatureEnum.enumValues)
  servingTemperature: ServingTemperature;

  @ApiProperty({ enum: cupSizeEnum.enumValues, enumName: 'CupSize' })
  @IsEnum(cupSizeEnum.enumValues)
  cupSize: CupSize;

  @ApiProperty({ enum: cupSealEnum.enumValues, enumName: 'CupSeal' })
  @IsEnum(cupSealEnum.enumValues)
  cupSeal: CupSeal;

  @ApiProperty({
    description: '每杯消耗一份的食譜；不能是綁定品項、選項或自製食材的食譜',
  })
  @IsString()
  @IsNotEmpty()
  recipeId: string;
}

export class UpdateTakeawayPackagingDto {
  @ApiProperty({
    description: '整組取代；沒列出的組合不扣包材',
    type: [TakeawayPackagingItemDto],
  })
  @IsArray()
  @ArrayUnique(packagingKey)
  @ValidateNested({ each: true })
  @Type(() => TakeawayPackagingItemDto)
  items: TakeawayPackagingItemDto[];
}

export class TakeawayPackagingResponseDto {
  @ApiProperty({
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
  })
  servingTemperature: ServingTemperature;
  @ApiProperty({ enum: cupSizeEnum.enumValues, enumName: 'CupSize' })
  cupSize: CupSize;
  @ApiProperty({ enum: cupSealEnum.enumValues, enumName: 'CupSeal' })
  cupSeal: CupSeal;
  @ApiProperty({
    description: 'null 代表這個組合還沒設定，賣出時不扣包材',
    nullable: true,
    type: String,
  })
  recipeId: string | null;
  @ApiProperty({ nullable: true, type: LocalizedTextDto })
  recipeName: LocalizedText | null;
  @ApiPropertyOptional({
    description:
      '每杯的包材成本；還沒設定或任一材料缺單價時為 null，無 purchasing 權限時不回傳',
    nullable: true,
    type: Number,
  })
  cost?: number | null;
}
