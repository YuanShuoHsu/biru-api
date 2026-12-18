import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import type {} from 'multer';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  AdminImageUploadParamsDto,
  ImageUploadResponseDto,
  MenuImageUploadParamsDto,
} from './dto/image-upload.dto.js';
import { ImageStorageService } from './image-storage.service.js';
import { ImageFile, ImageUpload } from './image-upload.decorators.js';

@ApiTags('images')
@Controller()
export class ImageUploadsController {
  constructor(private readonly imageStorage: ImageStorageService) {}

  @Post('images/:kind')
  @UseGuards(AdminGuard)
  @ImageUpload()
  @ApiOperation({
    summary: '上傳橫幅、門市照片、品牌目錄或新門市 logo 的圖片',
  })
  async uploadAdmin(
    @Param() { kind }: AdminImageUploadParamsDto,
    @ImageFile() file: Express.Multer.File,
  ): Promise<ImageUploadResponseDto> {
    return { url: await this.imageStorage.upload(kind, file) };
  }

  @Post('organizations/:organizationSlug/images/ingredient')
  @Roles(
    { inventory: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ImageUpload()
  @ApiOperation({ summary: '上傳門市食材的圖片' })
  async uploadIngredient(
    @ImageFile() file: Express.Multer.File,
  ): Promise<ImageUploadResponseDto> {
    return { url: await this.imageStorage.upload('ingredient', file) };
  }

  @Post('organizations/:organizationSlug/images/:kind')
  @Roles(
    { menu: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ImageUpload()
  @ApiOperation({ summary: '上傳門市菜單、分類、品項或客製選項的圖片' })
  async uploadMenu(
    @Param() { kind }: MenuImageUploadParamsDto,
    @ImageFile() file: Express.Multer.File,
  ): Promise<ImageUploadResponseDto> {
    return { url: await this.imageStorage.upload(kind, file) };
  }

  @Post('organizations/:organizationSlug/logo')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ImageUpload()
  @ApiOperation({ summary: '上傳門市 logo' })
  async uploadLogo(
    @ImageFile() file: Express.Multer.File,
  ): Promise<ImageUploadResponseDto> {
    return { url: await this.imageStorage.upload('organization', file) };
  }

  @Post('users/me/image')
  @ImageUpload()
  @ApiOperation({ summary: '上傳自己的頭像' })
  async uploadAvatar(
    @ImageFile() file: Express.Multer.File,
  ): Promise<ImageUploadResponseDto> {
    return { url: await this.imageStorage.upload('user', file) };
  }
}
