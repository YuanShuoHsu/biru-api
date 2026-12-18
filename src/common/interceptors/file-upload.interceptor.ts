import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  mixin,
  type NestInterceptor,
  type Type,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';

// https://docs.nestjs.com/techniques/file-upload
export const FileUploadInterceptor = (
  maxBytes: number,
  invalidFileError: () => HttpException,
): Type<NestInterceptor> => {
  const MulterInterceptor = FileInterceptor('file', {
    limits: { fileSize: maxBytes, files: 1 },
  });

  @Injectable()
  class Interceptor implements NestInterceptor {
    private readonly multer = new MulterInterceptor();

    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<unknown>> {
      // multer 的錯誤（超過上限、多個檔案）在 handler 執行前拋出；handler 的錯誤走回傳的 Observable，不經過這裡
      try {
        return await this.multer.intercept(context, next);
      } catch (error) {
        if (error instanceof HttpException) throw invalidFileError();
        throw error;
      }
    }
  }

  return mixin(Interceptor);
};
