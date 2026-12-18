import { Controller, Param, Post } from '@nestjs/common';
import type {} from 'multer';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  CatalogImageUploadParamsDto,
  ImageUploadResponseDto,
} from '../images/dto/image-upload.dto.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { ImageFile, ImageUpload } from '../images/image-upload.decorators.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { CatalogService } from './catalog.service.js';

@ApiTags('catalog')
@Controller()
export class StoreCatalogImagesController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly imageStorage: ImageStorageService,
  ) {}

  @Post('organizations/:organizationSlug/catalog/images/:kind')
  @Roles(
    { menu: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ImageUpload()
  @ApiOperation({ summary: '上傳本店獨家目錄分類、品項或客製選項的圖片' })
  async upload(
    @Param() { kind }: CatalogImageUploadParamsDto,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @ImageFile() file: Express.Multer.File,
  ): Promise<ImageUploadResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return { url: await this.imageStorage.upload(kind, file) };
  }
}
