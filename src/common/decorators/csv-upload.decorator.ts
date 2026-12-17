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
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import type { Observable } from 'rxjs';

import { CsvUploadDto } from '../dto/csv-import.dto.js';
import { importBadRequestError } from '../utils/import-errors.js';

export const CSV_IMPORT_MAX_BYTES = 1024 * 1024;

// https://docs.nestjs.com/techniques/file-upload
export const CsvFile = () =>
  UploadedFile(
    new ParseFilePipeBuilder()
      .addMaxSizeValidator({ maxSize: CSV_IMPORT_MAX_BYTES })
      .build({
        exceptionFactory: () => importBadRequestError('importFileInvalid'),
      }),
  );

const MulterInterceptor = FileInterceptor('file', {
  limits: { fileSize: CSV_IMPORT_MAX_BYTES + 1, files: 1 },
});

@Injectable()
class CsvFileInterceptor implements NestInterceptor {
  private readonly multer = new MulterInterceptor();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await this.multer.intercept(context, next);
    } catch (error) {
      if (error instanceof HttpException)
        throw importBadRequestError('importFileInvalid');
      throw error;
    }
  }
}

// https://docs.nestjs.com/openapi/operations#file-upload
export const CsvUpload = () =>
  applyDecorators(
    UseInterceptors(CsvFileInterceptor),
    ApiConsumes('multipart/form-data'),
    ApiBody({ type: CsvUploadDto }),
  );
