import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';

import { I18nLang } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { DineInTableTokenResponseDto } from './dto/dine-in-table-token.dto.js';
import { OrderQrService } from './order-qr.service.js';
import { ApiQrCardPdf, qrCardPdfFile } from './qr-card-pdf.decorator.js';
import { QrCardPdfService } from './qr-card-pdf.service.js';

@ApiTags('orders')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/dine-in-tables')
export class DineInTablesController {
  constructor(
    private readonly orderQrService: OrderQrService,
    private readonly qrCardPdfService: QrCardPdfService,
  ) {}

  @Get('pdf')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '下載內用桌卡 PDF（A6，一桌一頁）' })
  @ApiQuery({
    name: 'tableNumber',
    type: Number,
    required: false,
    description: '未帶時印出全部桌號',
  })
  @ApiQrCardPdf()
  async cardsPdf(
    @OrganizationId() organizationId: string,
    @Query('tableNumber', new ParseIntPipe({ optional: true }))
    tableNumber: number | undefined,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    return qrCardPdfFile(
      await this.qrCardPdfService.dineInTables(
        organizationId,
        tableNumber,
        toLanguage(lang),
      ),
      'dine-in-tables',
    );
  }

  @Get(':tableNumber/token')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '產生桌上 QR code 的桌號簽章' })
  findToken(
    @Param('organizationSlug') organizationSlug: string,
    @Param('tableNumber', ParseIntPipe) tableNumber: number,
  ): Promise<DineInTableTokenResponseDto> {
    return this.orderQrService.getDineInTableToken(
      organizationSlug,
      tableNumber,
    );
  }
}
