import {
  ApiPropertyOptional,
  IntersectionType,
  PickType,
} from '@nestjs/swagger';

import { Type } from 'class-transformer';
import { IsOptional, ValidateNested } from 'class-validator';

import { CreateMenuItemDto } from './create-menu-item.dto.js';
import { CreateOfferDto, StorePriceDto } from './create-offer.dto.js';

export class UpdateListingOfferDto extends IntersectionType(
  StorePriceDto,
  PickType(CreateOfferDto, ['priceSpecification'] as const),
) {}

// 品項內容改在品牌目錄編輯；這裡只剩本店的上架設定與售價
export class UpdateMenuItemListingDto extends PickType(CreateMenuItemDto, [
  'availableModes',
  'kitchenStationId',
  'orderTicketPrinterId',
] as const) {
  @ApiPropertyOptional({ type: UpdateListingOfferDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateListingOfferDto)
  offer?: UpdateListingOfferDto;
}
