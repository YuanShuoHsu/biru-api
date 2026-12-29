import { ApiProperty } from '@nestjs/swagger';

import { SingleMediaResponseDto } from '../../images/dto/single-media.dto.js';

export class PublicBannerResponseDto extends SingleMediaResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '依 lang 取出的替代文字' }) alt: string;
  @ApiProperty({ type: String, nullable: true }) url: string | null;
}
