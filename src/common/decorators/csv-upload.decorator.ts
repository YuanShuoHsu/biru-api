import {
  applyDecorators,
  ParseFilePipeBuilder,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';

import { CsvUploadDto } from '../dto/csv-import.dto.js';
import { FileUploadInterceptor } from '../interceptors/file-upload.interceptor.js';
import { importBadRequestError } from '../utils/import-errors.js';

export const CSV_IMPORT_MAX_BYTES = 1024 * 1024;

// https://docs.nestjs.com/techniques/file-upload
export const CsvFile = () =>
  UploadedFile(
    new ParseFilePipeBuilder().build({
      exceptionFactory: () => importBadRequestError('importFileInvalid'),
    }),
  );

// https://docs.nestjs.com/openapi/operations#file-upload
export const CsvUpload = () =>
  applyDecorators(
    UseInterceptors(
      FileUploadInterceptor(CSV_IMPORT_MAX_BYTES, () =>
        importBadRequestError('importFileInvalid'),
      ),
    ),
    ApiConsumes('multipart/form-data'),
    ApiBody({ type: CsvUploadDto }),
  );
