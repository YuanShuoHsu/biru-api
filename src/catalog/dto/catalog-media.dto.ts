import { ApiProperty } from '@nestjs/swagger';

import { IsNotEmpty, IsString } from 'class-validator';

export const MAX_CATALOG_MEDIA = 10;

export const CATALOG_MEDIA_DESCRIPTION =
  '封面之後的圖片，依陣列順序排列；整組取代。有圖片時封面（image）必須有值';

export class CatalogMediaDto {
  @ApiProperty({
    description:
      '以 catalogMedia 上傳後取得的網址；從封面移過來的圖片可以沿用原網址',
  })
  @IsString()
  @IsNotEmpty()
  image: string;
}

export class CatalogMediaResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  imageUrl: string;
}
