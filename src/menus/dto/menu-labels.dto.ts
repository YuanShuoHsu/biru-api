import { ApiProperty } from '@nestjs/swagger';

import { allergenEnum, type Allergen } from '../../db/schema/enums.js';
import { AnimalOriginsDto } from '../../inventory/dto/create-ingredient.dto.js';
import {
  VEGETARIAN_CATEGORIES,
  type VegetarianCategory,
} from '../../inventory/recipe-labels.js';

export class MenuLabelsDto {
  @ApiProperty({
    type: AnimalOriginsDto,
    description:
      '食譜原料（含自製半成品的原料）的豬肉、牛肉原產地，去重後依國家代碼排序；沒有該畜種時不帶該 key',
  })
  animalOrigins: AnimalOriginsDto;

  @ApiProperty({ description: '任一原料含基因改造' })
  geneticallyModified: boolean;

  @ApiProperty({
    enum: allergenEnum.enumValues,
    enumName: 'Allergen',
    isArray: true,
    description: '各原料過敏原的聯集',
  })
  allergens: Allergen[];

  @ApiProperty({
    enum: VEGETARIAN_CATEGORIES,
    enumName: 'VegetarianCategory',
    nullable: true,
    type: String,
    description: '臺灣素食五類；含肉類或海鮮、或 complete 為 false 時為 null',
  })
  vegetarianCategory: VegetarianCategory | null;

  @ApiProperty({
    description:
      '有食譜且食譜有原料；false 時無法推算，其他欄位為空值，不代表不含這些成分',
  })
  derivable: boolean;

  @ApiProperty({
    description:
      '有食譜，且每項原料（含自製半成品的原料）都填了標示；false 時其他欄位只是已知的部分，不代表不含沒列出的成分',
  })
  complete: boolean;
}
