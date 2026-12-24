import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsEnum, IsInt, Max, Min, ValidateIf } from 'class-validator';

import type { DrinkFacts, IngredientOrigins } from '../../db/schema/catalog.js';
import { cupSizeEnum, type CupSize } from '../../db/schema/enums.js';
import { IsCountryCodes } from '../../inventory/dto/create-ingredient.dto.js';

const MAX_DRINK_FACT = 9999;

// https://www.mohw.gov.tw/dl-77733-4fa783c8-9a5a-4c54-a991-d10339576237.html
export class DrinkFactsDto implements DrinkFacts {
  @ApiProperty({ enum: cupSizeEnum.enumValues, enumName: 'CupSize' })
  @IsEnum(cupSizeEnum.enumValues)
  cupSize: CupSize;

  @ApiProperty({
    description:
      '這個杯型整杯總咖啡因的最高值（毫克）；0 為不含咖啡因，null 為還沒填',
    example: 234,
    nullable: true,
    type: Number,
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_DRINK_FACT)
  caffeineMaxMg: number | null;

  @ApiProperty({
    description: '這個杯型整杯總糖量的最高值（公克）；null 為還沒填',
    example: 39,
    nullable: true,
    type: Number,
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_DRINK_FACT)
  sugarMaxG: number | null;

  @ApiProperty({
    description: '這個杯型整杯總熱量的最高值（大卡）；null 為還沒填',
    example: 298,
    nullable: true,
    type: Number,
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_DRINK_FACT)
  caloriesMaxKcal: number | null;
}

const countryCodes = (ingredient: string) =>
  ApiPropertyOptional({
    type: [String],
    example: ['BR', 'CO'],
    description: `${ingredient}原料的原產地（國），兩個以上時依含量由高到低排列；ISO 3166-1 alpha-2`,
  });

export class IngredientOriginsDto implements IngredientOrigins {
  @countryCodes('茶葉')
  @IsCountryCodes()
  tea?: string[];

  @countryCodes('咖啡')
  @IsCountryCodes()
  coffee?: string[];
}
