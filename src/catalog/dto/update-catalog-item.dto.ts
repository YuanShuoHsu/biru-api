import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import { IsNotEmpty, IsString, ValidateIf } from 'class-validator';

import { CreateCatalogItemDto } from './create-catalog-item.dto.js';

export class UpdateCatalogItemDto extends PartialType(CreateCatalogItemDto, {
  skipNullProperties: false,
}) {
  @ApiPropertyOptional({
    description:
      '移到另一個目錄分類，排在該分類最前面；品牌品項只能放在品牌分類，獨家品項可放在品牌分類或同門市的獨家分類',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  catalogSectionId?: string;
}
