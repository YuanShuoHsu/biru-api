import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import type {} from 'multer';

import {
  CsvFile,
  CsvUpload,
} from '../common/decorators/csv-upload.decorator.js';
import {
  CsvImportQueryDto,
  ImportResultDto,
} from '../common/dto/csv-import.dto.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  CATALOG_IMPORT_KINDS,
  CatalogImportService,
  type CatalogImportKind,
} from './catalog-import.service.js';

@ApiTags('catalog')
@ApiParam({ name: 'kind', enum: CATALOG_IMPORT_KINDS })
@UseGuards(AdminGuard)
@Controller('catalog/imports')
export class CatalogImportsController {
  constructor(private readonly catalogImportService: CatalogImportService) {}

  @Get(':kind/template.csv')
  @ApiOperation({ summary: '下載品牌目錄匯入範本 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  template(
    @Param('kind', new ParseEnumPipe(CATALOG_IMPORT_KINDS))
    kind: CatalogImportKind,
  ): StreamableFile {
    return new StreamableFile(
      Buffer.from(this.catalogImportService.template(kind)),
      {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="catalog-${kind}.csv"`,
      },
    );
  }

  @Post(':kind')
  @HttpCode(HttpStatus.OK)
  @CsvUpload()
  @ApiOperation({
    summary:
      '以 CSV 匯入品牌目錄：以繁體中文名稱比對，同名更新、沒有就新增，留白不改；任一列有錯就全部不寫入',
  })
  import(
    @Param('kind', new ParseEnumPipe(CATALOG_IMPORT_KINDS))
    kind: CatalogImportKind,
    @Query() { dryRun }: CsvImportQueryDto,
    @CsvFile() file: Express.Multer.File,
    @Session() session: UserSession,
  ): Promise<ImportResultDto> {
    return this.catalogImportService.import(kind, file.buffer, {
      dryRun,
      actor: session.user,
    });
  }
}
