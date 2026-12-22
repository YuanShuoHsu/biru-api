import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';

import { CreateMenuItemDto } from './create-menu-item.dto.js';
import { CreateMenuSectionDto } from './create-menu-section.dto.js';
import { CreateListingOfferDto } from './create-offer.dto.js';
import { UpdateModifierDto } from './update-modifier.dto.js';

export class CreateMenuItemListingDto extends PickType(CreateMenuItemDto, [
  'availableModes',
  'kitchenStationId',
  'orderTicketPrinterId',
] as const) {
  @ApiProperty({ description: '要上架的品牌或本店獨家目錄品項' })
  @IsString()
  @IsNotEmpty()
  catalogItemId: string;

  @ApiPropertyOptional({
    type: CreateListingOfferDto,
    description: '省略時以跟隨品牌售價、供應中建立',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateListingOfferDto)
  offer?: CreateListingOfferDto;
}

export class UpdateCatalogSectionSettingsDto extends PickType(
  CreateMenuSectionDto,
  ['orderTicketPrinterId', 'kitchenStationId'] as const,
) {
  @ApiPropertyOptional({
    description: '在本店點餐菜單隱藏這個分類與其下所有品項',
  })
  @IsOptional()
  @IsBoolean()
  hidden?: boolean;
}

export class UpdateCatalogModifierSettingsDto extends PickType(
  UpdateModifierDto,
  ['availableModes'] as const,
) {
  @ApiPropertyOptional({
    example: '10.00',
    nullable: true,
    type: String,
    description: '本店加價；null 代表跟隨目錄選項的建議加價',
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  priceAdjustment?: string | null;
}
