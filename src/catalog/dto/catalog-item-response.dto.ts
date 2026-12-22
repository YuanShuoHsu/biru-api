import { ApiProperty, PickType } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  spiceLevelEnum,
  type LocalizedText,
  type SpiceLevel,
} from '../../db/schema/enums.js';
import { PriceSpecificationDto } from '../../menus/dto/create-offer.dto.js';
import { MenuItemResponseDto } from '../../menus/dto/menu-item-response.dto.js';

export class CatalogItemAddOnResponseDto {
  @ApiProperty({ nullable: true, type: String })
  catalogItemId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogSectionId: string | null;

  @ApiProperty({
    description: '加購價；null 為原價',
    nullable: true,
    type: String,
    example: '30.00',
  })
  price: string | null;
}

export class CatalogItemResponseDto extends PickType(MenuItemResponseDto, [
  'id',
  'description',
  'imageUrl',
  'suitableForDiet',
  'servingTemperatures',
  'recommendedServingTemperatureLevel',
  'sweetness',
  'fixedSweetnessLevel',
  'recommendedSweetnessLevel',
  'nutrition',
  'createdAt',
  'updatedAt',
]) {
  @ApiProperty({ type: LocalizedTextDto })
  name: LocalizedText;

  @ApiProperty({
    description: '推薦的辣度；只在點餐時標示',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  recommendedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '不能調辣度的辣味品項的辣度',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  fixedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: 'null 為品牌品項，有值為該門市的獨家品項',
    nullable: true,
    type: String,
  })
  ownerOrganizationId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogSectionId: string | null;

  @ApiProperty({ nullable: true, type: String, example: '150.00' })
  suggestedPrice: string | null;

  @ApiProperty({ type: PriceSpecificationDto, nullable: true })
  priceSpecification: PriceSpecificationDto | null;

  @ApiProperty()
  discontinued: boolean;

  @ApiProperty({
    description: '在這個品項停用的目錄客製選項 id',
    type: [String],
  })
  excludedModifierIds: string[];

  @ApiProperty({
    description: '這個品項連結的目錄選項群組 id，依排列順序',
    type: [String],
  })
  modifierGroupIds: string[];

  @ApiProperty({
    description: '這個品項的加購目標，依排列順序',
    type: [CatalogItemAddOnResponseDto],
  })
  addOns: CatalogItemAddOnResponseDto[];

  @ApiProperty()
  sortOrder: number;
}

export class CatalogItemListResponseDto {
  @ApiProperty({ type: [CatalogItemResponseDto] })
  data: CatalogItemResponseDto[];
  @ApiProperty() total: number;
}
