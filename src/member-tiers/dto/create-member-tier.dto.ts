import { ApiProperty } from '@nestjs/swagger';

import { IsNumber, Max, Min } from 'class-validator';
import {
  IsCompleteLocalizedText,
  IsLocalizedText,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

export class CreateMemberTierDto {
  @ApiProperty({
    type: LocalizedTextDto,
    example: { 'zh-TW': '銀級', en: 'Silver' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiProperty({ example: 3000, description: '升到這個等級的消費門檻（NT$）' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  threshold: number;
}
