import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional, IsString, ValidateIf } from 'class-validator';

import {
  catalogMediaTypeEnum,
  type CatalogMedia,
} from '../../db/schema/catalog.js';

export class SingleMediaDto {
  @ApiProperty({
    description: '上傳端點回傳的圖片網址；影片與 3D 模型時是它的預覽圖',
  })
  @IsString()
  image: string;

  @ApiPropertyOptional({
    description: '要和 mediaUrl 一起帶；新增時未帶為 image',
    enum: catalogMediaTypeEnum.enumValues,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(catalogMediaTypeEnum.enumValues)
  mediaType?: CatalogMedia['type'];

  @ApiPropertyOptional({
    description:
      '從 media-uploads 取得並上傳完的影片或 3D 模型網址；mediaType 為 image 時不帶',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  mediaUrl?: string | null;
}

export class SingleMediaResponseDto {
  @ApiProperty({
    description: '圖片；影片與 3D 模型時是它的預覽圖',
    nullable: true,
    type: String,
  })
  imageUrl: string | null;

  @ApiProperty({ enum: catalogMediaTypeEnum.enumValues })
  mediaType: CatalogMedia['type'];

  @ApiProperty({
    description: '影片或 3D 模型的網址；mediaType 為 image 時為 null',
    nullable: true,
    type: String,
  })
  mediaUrl: string | null;
}
