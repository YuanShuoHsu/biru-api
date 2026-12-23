import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';

import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import {
  IsCompleteLocalizedText,
  IsLocalizedText,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { TICKETS_PER_ORDER_MAX } from '../../ecpay/services/ecpay-ticket.service.js';

export class CreatePrepaidPlanDto {
  @ApiProperty({
    type: LocalizedTextDto,
    example: { 'zh-TW': '拿鐵寄杯 10 送 1', en: 'Latte 10 + 1' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiProperty({
    description: '每張券可兌換一份的品牌目錄品項；建立後不能更改',
  })
  @IsString()
  @IsNotEmpty()
  catalogItemId: string;

  @ApiProperty({ maximum: TICKETS_PER_ORDER_MAX, minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(TICKETS_PER_ORDER_MAX)
  paidQuantity: number;

  @ApiPropertyOptional({
    description: '未帶為 0',
    maximum: TICKETS_PER_ORDER_MAX,
    minimum: 0,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(TICKETS_PER_ORDER_MAX)
  giftQuantity?: number;

  @ApiProperty({ description: '每張付費券的售價，整數新臺幣', minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(99999)
  unitPrice: number;

  @ApiPropertyOptional({ description: '是否開放購買；未帶為開放' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePrepaidPlanDto extends PartialType(
  OmitType(CreatePrepaidPlanDto, ['catalogItemId'] as const),
  { skipNullProperties: false },
) {}
