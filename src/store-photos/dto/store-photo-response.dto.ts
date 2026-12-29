import { ApiProperty } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { SingleMediaResponseDto } from '../../images/dto/single-media.dto.js';

export class StorePhotoResponseDto extends SingleMediaResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) alt: LocalizedText;
  @ApiProperty() isActive: boolean;
  @ApiProperty() sortOrder: number;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class StorePhotoListResponseDto {
  @ApiProperty({ type: [StorePhotoResponseDto] }) data: StorePhotoResponseDto[];
  @ApiProperty() total: number;
}
