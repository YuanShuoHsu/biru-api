import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';

import { MenuItemRecipeResponseDto } from './menu-item-recipe-response.dto.js';
import { OfferResponseDto } from './offer-response.dto.js';

export class MenuItemResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  menuId: string;

  @ApiProperty({
    description: '工作站；null 時沿用所屬分類',
    nullable: true,
    type: String,
  })
  kitchenStationId: string | null;

  @ApiProperty()
  catalogItemId: string;

  @ApiProperty({
    type: LocalizedTextDto,
    description: '目錄品項的名稱',
  })
  name: LocalizedText;

  @ApiProperty({
    description: '可販售的點餐模式',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  availableModes: OrderMode[];

  @ApiPropertyOptional({ type: OfferResponseDto })
  offer: OfferResponseDto | null;

  @ApiPropertyOptional({ type: MenuItemRecipeResponseDto })
  recipe?: MenuItemRecipeResponseDto | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
