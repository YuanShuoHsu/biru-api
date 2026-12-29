import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

import { StoreDiningRulesDto } from './dining-rules.dto.js';

export class MenuResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  organizationId: string;

  @ApiProperty({ type: LocalizedTextDto })
  name: LocalizedText;

  @ApiPropertyOptional({
    type: LocalizedTextDto,
    nullable: true,
    description: '門市自己寫的用餐須知；null 時用品牌的',
  })
  description: LocalizedText | null;

  @ApiPropertyOptional({
    type: LocalizedTextDto,
    nullable: true,
    description: '用品牌的用餐須知時，這間門市另外加在最後的規定',
  })
  extraDiningRules: LocalizedText | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({ description: '這間門市現在顯示給客人看的用餐須知' })
  diningRules: StoreDiningRulesDto;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
