import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsArray,
  IsEnum,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  IMAGE_DATA_URL_MAX_LENGTH,
  IMAGE_INPUT_PATTERN,
} from '../../common/constants/image.js';

import {
  IsLocalizedText,
  IsCompleteLocalizedText,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  itemAvailabilityEnum,
  type ItemAvailability,
} from '../../db/schema/menus.js';
import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';

import { ModifierStockDto } from './modifier-stock.dto.js';

export class CreateModifierDto extends ModifierStockDto {
  @ApiProperty({
    type: LocalizedTextDto,
    description: '選項名稱，如「半糖」「珍珠」',
    example: { 'zh-TW': '半糖', en: 'Half Sugar' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  displayName: LocalizedText;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(IMAGE_DATA_URL_MAX_LENGTH)
  @Matches(IMAGE_INPUT_PATTERN)
  image?: string | null;

  @ApiPropertyOptional({
    description: '加價金額；省略代表不影響價格',
    example: '10.00',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  priceAdjustment?: string | null;

  @ApiPropertyOptional({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(itemAvailabilityEnum.enumValues)
  availability?: ItemAvailability;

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
}
