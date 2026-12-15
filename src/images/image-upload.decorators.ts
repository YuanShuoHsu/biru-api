import {
  applyDecorators,
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  type NestInterceptor,
  ParseFilePipeBuilder,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';

import { IMAGE_UPLOAD_MAX_BYTES } from '../common/constants/image.js';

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

const MulterInterceptor = FileInterceptor('file', {
  limits: { fileSize: IMAGE_UPLOAD_MAX_BYTES, files: 1 },
});

@Injectable()
class ImageFileInterceptor implements NestInterceptor {
  private readonly multer = new MulterInterceptor();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    // multer 的錯誤（超過上限、多個檔案）在 handler 執行前拋出；handler 的錯誤走回傳的 Observable，不經過這裡
    try {
      return await this.multer.intercept(context, next);
    } catch (error) {
      if (error instanceof HttpException)
        throw badRequestError('imageFileInvalid');
      throw error;
    }
  }
}

// https://docs.nestjs.com/custom-decorators#decorator-composition
// https://docs.nestjs.com/openapi/operations#file-upload
export const ImageUpload = () =>
  applyDecorators(
    UseInterceptors(ImageFileInterceptor),
    ApiConsumes('multipart/form-data'),
    ApiBody({ type: ImageUploadDto }),
  );
