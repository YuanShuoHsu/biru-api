import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

export class CatalogModifierGroupResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ type: LocalizedTextDto })
  displayName: LocalizedText;

  @ApiProperty({ description: '最少選擇數量；>= 1 代表必選' })
  minSelectionCount: number;

  @ApiPropertyOptional({ description: '最多選擇數量；null 為不限' })
  maxSelectionCount: number | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({
    description: 'null 為品牌群組，有值為該門市的獨家群組',
    nullable: true,
    type: String,
  })
  ownerOrganizationId: string | null;
}

export class CatalogModifierGroupListResponseDto {
  @ApiProperty({ type: [CatalogModifierGroupResponseDto] })
  data: CatalogModifierGroupResponseDto[];
  @ApiProperty() total: number;
}
