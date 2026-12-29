import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import {
  IsLocalizedText,
  IsCompleteLocalizedText,
  MaxLocalizedTextLength,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { emptyLocalizedTextToNull } from '../../common/utils/localized-text.js';
import type { LocalizedText } from '../../db/schema/enums.js';

export class CreateMenuDto {
  @ApiProperty({
    type: LocalizedTextDto,
    example: { 'zh-TW': '午餐菜單', en: 'Lunch Menu' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiPropertyOptional({
    type: LocalizedTextDto,
    nullable: true,
    description: '門市自己寫的用餐須知；null 時用品牌的',
  })
  @IsOptional()
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @Transform(({ value }: { value: unknown }) => emptyLocalizedTextToNull(value))
  description?: LocalizedText | null;

  @ApiPropertyOptional({
    type: LocalizedTextDto,
    nullable: true,
    description: '用品牌的用餐須知時，這間門市另外加在最後的規定',
  })
  @IsOptional()
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @MaxLocalizedTextLength(500)
  @Transform(({ value }: { value: unknown }) => emptyLocalizedTextToNull(value))
  extraDiningRules?: LocalizedText | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  image?: string | null;
}
