import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';

import { IMAGE_ALT_MAX_LENGTH } from '../../common/constants/image.js';
import {
  IsCompleteLocalizedText,
  IsLocalizedText,
  MaxLocalizedTextLength,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { SingleMediaDto } from '../../images/dto/single-media.dto.js';

export class CreateStorePhotoDto extends SingleMediaDto {
  @ApiProperty({
    type: LocalizedTextDto,
    description: '替代文字',
    example: { 'zh-TW': '門市外觀', en: 'Storefront' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @MaxLocalizedTextLength(IMAGE_ALT_MAX_LENGTH)
  alt: LocalizedText;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: '未帶時排在最後' })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder?: number;
}

export class UpdateStorePhotoDto extends PartialType(CreateStorePhotoDto, {
  skipNullProperties: false,
}) {}
