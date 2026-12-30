import { ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import { IsOptional, ValidateNested } from 'class-validator';

import { StorePriceDto } from './create-offer.dto.js';
import { ListingSettingsDto } from './store-listing.dto.js';

// 品項內容改在品牌目錄編輯；這裡只剩本店的上架設定與售價
export class UpdateMenuItemListingDto extends ListingSettingsDto {
  @ApiPropertyOptional({ type: StorePriceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StorePriceDto)
  offer?: StorePriceDto;
}
