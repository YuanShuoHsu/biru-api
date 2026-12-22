import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  itemAvailabilityEnum,
  type ItemAvailability,
} from '../../db/schema/menus.js';
import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';

import {
  EligibleQuantityDto,
  QuantitativeValueDto,
} from './create-offer.dto.js';

export class ModifierResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true, type: String })
  menuId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogModifierId: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: '本店覆寫列沒有群組，群組在 catalogModifierId 的目錄選項',
  })
  modifierGroupId: string | null;

  @ApiProperty({
    type: LocalizedTextDto,
    nullable: true,
    description: '本店覆寫列沒有名稱，名稱在 catalogModifierId 的目錄選項',
  })
  displayName: LocalizedText | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiPropertyOptional({ description: '加價金額；null 代表不影響價格' })
  priceAdjustment: string | null;

  @ApiProperty({ description: 'priceAdjustment 的幣別；來自店家設定' })
  priceCurrency: string;

  @ApiPropertyOptional({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  availability: ItemAvailability | null;

  @ApiProperty({
    description:
      'true 代表系統因剩餘數量歸零而自動售完，補回數量後會自動恢復供應',
  })
  autoSoldOut: boolean;

  @ApiPropertyOptional({ type: QuantitativeValueDto })
  inventoryLevel: QuantitativeValueDto | null;

  @ApiPropertyOptional({
    description: '每日限量；null 代表非每日限量',
    nullable: true,
    type: Number,
  })
  dailyLimit: number | null;

  @ApiPropertyOptional({
    type: EligibleQuantityDto,
    description: '限購；null 代表不限購',
    nullable: true,
  })
  eligibleQuantity: EligibleQuantityDto | null;

  @ApiProperty({
    description: '可販售的點餐模式',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  availableModes: OrderMode[];

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class ModifierListResponseDto {
  @ApiProperty({ type: [ModifierResponseDto] }) data: ModifierResponseDto[];
  @ApiProperty() total: number;
}
