import { ApiProperty } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

export class IngredientMenuItemDto {
  @ApiProperty({
    enum: ['menuItem', 'modifier'],
    enumName: 'IngredientMenuItemType',
  })
  type: 'menuItem' | 'modifier';
  @ApiProperty({ description: '品項 id，或客製選項的目錄 id' }) id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty() menuId: string;
  @ApiProperty({ type: LocalizedTextDto }) menuName: LocalizedText;
}
