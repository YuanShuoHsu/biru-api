import {
  applyDecorators,
  Controller,
  HttpStatus,
  Param,
  ParseFilePipeBuilder,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type {} from 'multer';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';

import { IMAGE_UPLOAD_MAX_BYTES } from '../common/constants/image.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  AdminImageUploadParamsDto,
  ImageUploadDto,
  ImageUploadResponseDto,
  MenuImageUploadParamsDto,
} from './dto/image-upload.dto.js';
import { badRequestError } from './image-errors.js';
import { ImageStorageService } from './image-storage.service.js';

// https://docs.nestjs.com/techniques/file-upload
const ImageFile = () =>
  UploadedFile(
    new ParseFilePipeBuilder()
      .addFileTypeValidator({
        fileType: /^image\/(?:png|jpeg|webp)$/,
        overrideMimeType: true,
      })
      .addMaxSizeValidator({ maxSize: IMAGE_UPLOAD_MAX_BYTES })
      .build({
        errorHttpStatusCode: HttpStatus.BAD_REQUEST,
        exceptionFactory: () => badRequestError('imageFileInvalid'),
      }),
  );

// https://docs.nestjs.com/custom-decorators#decorator-composition
// https://docs.nestjs.com/openapi/operations#file-upload
const ImageUpload = () =>
  applyDecorators(
    UseInterceptors(
      FileInterceptor('file', {
        limits: { fileSize: IMAGE_UPLOAD_MAX_BYTES, files: 1 },
      }),
    ),
    ApiConsumes('multipart/form-data'),
    ApiBody({ type: ImageUploadDto }),
  );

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
