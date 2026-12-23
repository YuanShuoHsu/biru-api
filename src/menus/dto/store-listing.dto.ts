import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';

import { CreateListingOfferDto } from './create-offer.dto.js';

export class ListingSettingsDto {
  @ApiPropertyOptional({
    description: '可販售的點餐模式；省略代表四種全開',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsEnum(orderModeEnum.enumValues, { each: true })
  availableModes?: OrderMode[];

  @ApiPropertyOptional({
    description: '工作站；null 時沿用所屬分類',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  kitchenStationId?: string | null;
}

export class CreateMenuItemListingDto extends ListingSettingsDto {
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

export class UpdateCatalogSectionSettingsDto {
  @ApiPropertyOptional({
    description: '工作站；null 時沿用上層分類',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  kitchenStationId?: string | null;

  @ApiPropertyOptional({
    description: '在本店點餐菜單隱藏這個分類與其下所有品項',
  })
  @IsOptional()
  @IsBoolean()
  hidden?: boolean;
}

export class UpdateCatalogModifierSettingsDto {
  @ApiPropertyOptional({
    description: '可販售的點餐模式',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsEnum(orderModeEnum.enumValues, { each: true })
  availableModes?: OrderMode[];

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
