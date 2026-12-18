import { ApiProperty } from '@nestjs/swagger';

import { IsIn, IsString } from 'class-validator';

export const CATALOG_UPLOAD_IMAGE_KINDS = [
  'catalogSection',
  'catalogItem',
  'catalogModifier',
] as const;

export const ADMIN_UPLOAD_IMAGE_KINDS = [
  'banner',
  'storePhoto',
  ...CATALOG_UPLOAD_IMAGE_KINDS,
  'organization',
] as const;

export const MENU_UPLOAD_IMAGE_KINDS = [
  'menu',
  'menuSection',
  'menuItem',
  'modifier',
] as const;

export class ImageUploadDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: '1 MB 以內的 PNG、JPEG 或 WebP',
  })
  file: unknown;
}

export class AdminImageUploadParamsDto {
  @ApiProperty({ enum: ADMIN_UPLOAD_IMAGE_KINDS })
  @IsIn(ADMIN_UPLOAD_IMAGE_KINDS)
  kind: (typeof ADMIN_UPLOAD_IMAGE_KINDS)[number];
}

export class MenuImageUploadParamsDto {
  @ApiProperty()
  @IsString()
  organizationSlug: string;

  @ApiProperty({ enum: MENU_UPLOAD_IMAGE_KINDS })
  @IsIn(MENU_UPLOAD_IMAGE_KINDS)
  kind: (typeof MENU_UPLOAD_IMAGE_KINDS)[number];
}

export class CatalogImageUploadParamsDto {
  @ApiProperty()
  @IsString()
  organizationSlug: string;

  @ApiProperty({ enum: CATALOG_UPLOAD_IMAGE_KINDS })
  @IsIn(CATALOG_UPLOAD_IMAGE_KINDS)
  kind: (typeof CATALOG_UPLOAD_IMAGE_KINDS)[number];
}

export class ImageUploadResponseDto {
  @ApiProperty({
    description:
      '寫入 image／logo 欄位的網址；未設定儲存空間時是圖片的 data URL',
  })
  url: string;
}
