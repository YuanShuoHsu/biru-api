import { ApiProperty, PartialType } from '@nestjs/swagger';

import {
  IsCompleteLocalizedText,
  IsLocalizedText,
  MaxLocalizedTextLength,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

class DiningRulesInputDto {
  @ApiProperty({ type: LocalizedTextDto })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @MaxLocalizedTextLength(100)
  name: LocalizedText;

  @ApiProperty({ type: LocalizedTextDto })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @MaxLocalizedTextLength(2000)
  description: LocalizedText;
}

export class UpdateDiningRulesDto extends PartialType(DiningRulesInputDto, {
  skipNullProperties: false,
}) {}

export class DiningRulesDto {
  @ApiProperty({ type: LocalizedTextDto })
  name: LocalizedText;

  @ApiProperty({ type: LocalizedTextDto })
  description: LocalizedText;

  @ApiProperty()
  updatedAt: Date;
}

export class StoreDiningRulesDto {
  @ApiProperty({
    description: '門市沒有自己寫用餐須知，標題與內容都用品牌的',
  })
  followsBrand: boolean;

  @ApiProperty({
    description:
      '品牌內容提到 Wi-Fi，但這間門市還沒設定 Wi-Fi，所以那幾句沒有顯示',
  })
  hidesWifi: boolean;

  @ApiProperty({ type: LocalizedTextDto })
  name: LocalizedText;

  @ApiProperty({ type: LocalizedTextDto, nullable: true })
  description: LocalizedText | null;
}
