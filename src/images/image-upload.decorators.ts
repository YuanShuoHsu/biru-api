import {
  applyDecorators,
  ParseFilePipeBuilder,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';

import { IMAGE_UPLOAD_MAX_BYTES } from '../common/constants/image.js';
import { FileUploadInterceptor } from '../common/interceptors/file-upload.interceptor.js';

import { ImageUploadDto } from './dto/image-upload.dto.js';
import { badRequestError } from './image-errors.js';

// https://docs.nestjs.com/techniques/file-upload
export const ImageFile = () =>
  UploadedFile(
    new ParseFilePipeBuilder()
      .addFileTypeValidator({
        fileType: /^image\/(?:png|jpeg|webp)$/,
        overrideMimeType: true,
      })
      .build({
        exceptionFactory: () => badRequestError('imageFileInvalid'),
      }),
  );

// https://docs.nestjs.com/custom-decorators#decorator-composition
// https://docs.nestjs.com/openapi/operations#file-upload
export const ImageUpload = () =>
  applyDecorators(
    UseInterceptors(
      FileUploadInterceptor(IMAGE_UPLOAD_MAX_BYTES, () =>
        badRequestError('imageFileInvalid'),
      ),
    ),
    ApiConsumes('multipart/form-data'),
    ApiBody({ type: ImageUploadDto }),
  );
