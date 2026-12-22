import { ApiProperty, PickType } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  itemAvailabilityEnum,
  type ItemAvailability,
} from '../../db/schema/menus.js';
import {
  EligibleQuantityDto,
  QuantitativeValueDto,
} from '../../menus/dto/create-offer.dto.js';
import { ModifierResponseDto } from '../../menus/dto/modifier-response.dto.js';

import { CatalogModifierResponseDto } from './catalog-modifier-response.dto.js';

export class StoreCatalogModifierSettingsDto extends PickType(
  ModifierResponseDto,
  ['autoSoldOut', 'availableModes'],
) {
  @ApiProperty({
    description: '本店加價；null 代表跟隨目錄選項的建議加價',
    example: '10.00',
    nullable: true,
    type: String,
  })
  priceAdjustment: string | null;

  @ApiProperty({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  availability: ItemAvailability;

  @ApiProperty({ type: QuantitativeValueDto, nullable: true })
  inventoryLevel: QuantitativeValueDto | null;

  @ApiProperty({
    description: '每日限量；null 代表非每日限量',
    nullable: true,
    type: Number,
  })
  dailyLimit: number | null;

  @ApiProperty({
    description: '限購；null 代表不限購',
    type: EligibleQuantityDto,
    nullable: true,
  })
  eligibleQuantity: EligibleQuantityDto | null;
}

export class StoreCatalogModifierResponseDto extends PickType(
  CatalogModifierResponseDto,
  [
    'id',
    'catalogModifierGroupId',
    'displayName',
    'imageUrl',
    'priceAdjustment',
    'sortOrder',
    'createdAt',
    'updatedAt',
  ],
) {
  @ApiProperty({ type: LocalizedTextDto })
  catalogModifierGroupName: LocalizedText;

  @ApiProperty({
    description: 'null 為品牌選項，有值為該門市的獨家選項',
    nullable: true,
    type: String,
  })
  ownerOrganizationId: string | null;

  @ApiProperty({ description: '加價的幣別；來自店家設定' })
  priceCurrency: string;

  @ApiProperty({
    description: '本店設定；還沒設定過時是預設值',
    type: StoreCatalogModifierSettingsDto,
  })
  settings: StoreCatalogModifierSettingsDto;
}

export class StoreCatalogModifierListResponseDto {
  @ApiProperty({ type: [StoreCatalogModifierResponseDto] })
  data: StoreCatalogModifierResponseDto[];
  @ApiProperty() total: number;
}
