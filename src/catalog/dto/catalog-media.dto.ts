import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';

import {
  catalogMediaTypeEnum,
  type CatalogMedia,
} from '../../db/schema/catalog.js';
import {
  MEDIA_FILE_TYPES,
  type MediaFileType,
} from '../../images/media-file.js';

export const MAX_CATALOG_MEDIA = 10;

export const CATALOG_MEDIA_DESCRIPTION =
  '封面之後的圖片、影片與 3D 模型，依陣列順序排列；整組取代。有媒體時封面（image）必須有值';

export class CatalogMediaDto {
  @ApiPropertyOptional({
    default: 'image',
    enum: catalogMediaTypeEnum.enumValues,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(catalogMediaTypeEnum.enumValues)
  type?: CatalogMedia['type'];

  @ApiProperty({
    description:
      '以 catalogMedia 上傳後取得的網址；從封面移過來的圖片可以沿用原網址。影片與 3D 模型時是它的預覽圖',
  })
  @IsString()
  @IsNotEmpty()
  image: string;

  @ApiPropertyOptional({
    description:
      '從 media-uploads 取得並上傳完的影片或 3D 模型網址；type 為 image 時不帶',
    nullable: true,
    type: String,
  })
  @ValidateIf(
    ({ type = 'image' }: CatalogMediaDto, value) =>
      type !== 'image' || value != null,
  )
  @IsString()
  @IsNotEmpty()
  url?: string | null;
}

// 同一支影片可以換預覽圖，所以影片和模型以檔案網址辨認是不是同一筆
export const catalogMediaKey = ({
  image,
  url,
}: Pick<CatalogMediaDto, 'image' | 'url'>) => url ?? image;

export class CatalogMediaResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: catalogMediaTypeEnum.enumValues })
  type: CatalogMedia['type'];

  @ApiProperty({ description: '圖片；影片與 3D 模型時是它的預覽圖' })
  imageUrl: string;

  @ApiProperty({
    description: '影片或 3D 模型的網址；type 為 image 時為 null',
    nullable: true,
    type: String,
  })
  url: string | null;
}

export class CreateCatalogMediaUploadDto {
  @ApiProperty({ enum: MEDIA_FILE_TYPES })
  @IsIn(MEDIA_FILE_TYPES)
  type: MediaFileType;

  @ApiProperty({
    description: '檔案大小（bytes）；影片 20 MB、3D 模型 10 MB 以內',
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  size: number;
}

export class CatalogMediaUploadResponseDto {
  @ApiProperty({
    description: '以 PUT 直接把檔案上傳到這個網址，10 分鐘內有效',
  })
  uploadUrl: string;

  @ApiProperty({
    additionalProperties: { type: 'string' },
    description: 'PUT 時必須原樣帶上的標頭',
    type: 'object',
  })
  headers: Record<string, string>;

  @ApiProperty({ description: '上傳完後寫入 media[].url 或 mediaUrl 的網址' })
  url: string;
}
