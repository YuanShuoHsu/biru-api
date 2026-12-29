import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { AdminGuard } from '../common/guards/admin.guard.js';
import { MediaStorageService } from '../images/media-storage.service.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { CatalogService } from './catalog.service.js';
import {
  CatalogMediaUploadResponseDto,
  CreateCatalogMediaUploadDto,
} from './dto/catalog-media.dto.js';

@ApiTags('catalog')
@Controller()
export class CatalogMediaUploadsController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly mediaStorage: MediaStorageService,
  ) {}

  @Post('catalog/media-uploads')
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: '取得品牌目錄、輪播圖與門市照片的影片或 3D 模型上傳網址',
  })
  createAdmin(
    @Body() { type, size }: CreateCatalogMediaUploadDto,
  ): Promise<CatalogMediaUploadResponseDto> {
    return this.mediaStorage.createUpload(type, size);
  }

  @Post('organizations/:organizationSlug/catalog/media-uploads')
  @Roles(
    { menu: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ApiParam({ name: 'organizationSlug', type: String })
  @ApiOperation({ summary: '取得本店獨家目錄影片或 3D 模型的上傳網址' })
  async createStore(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() { type, size }: CreateCatalogMediaUploadDto,
  ): Promise<CatalogMediaUploadResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.mediaStorage.createUpload(type, size);
  }
}
