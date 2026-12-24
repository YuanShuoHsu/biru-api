import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Post,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { I18nLang } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { OrderModeTokenResponseDto } from './dto/order-mode-token.dto.js';
import {
  modeTokenOrderModes,
  type ModeTokenOrderMode,
} from './order-qr-token.js';
import { ORDER_PAGE_MODES } from './order-page-modes.js';
import { OrderQrService } from './order-qr.service.js';
import {
  ApiQrCardLang,
  ApiQrCardPdf,
  qrCardPdfFile,
} from './qr-card-pdf.decorator.js';
import { QrCardPdfService } from './qr-card-pdf.service.js';
import { QrCardPrintService } from './qr-card-print.service.js';

@ApiTags('orders')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/order-modes')
export class OrderModesController {
  constructor(
    private readonly orderQrService: OrderQrService,
    private readonly qrCardPdfService: QrCardPdfService,
    private readonly qrCardPrintService: QrCardPrintService,
  ) {}

  @Get(':mode/token')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '產生櫃台／得來速 QR code 的點餐方式簽章' })
  findToken(
    @Param('organizationSlug') organizationSlug: string,
    @Param('mode', new ParseEnumPipe(modeTokenOrderModes))
    mode: ModeTokenOrderMode,
  ): Promise<OrderModeTokenResponseDto> {
    return this.orderQrService.getOrderModeToken(organizationSlug, mode);
  }

  @Get(':mode/pdf')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '下載現場外帶／貓速通 QR 卡片 PDF（A6）' })
  @ApiQrCardPdf()
  async cardPdf(
    @OrganizationId() organizationId: string,
    @Param('mode', new ParseEnumPipe(modeTokenOrderModes))
    mode: ModeTokenOrderMode,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    return qrCardPdfFile(
      await this.qrCardPdfService.orderMode(
        organizationId,
        mode,
        toLanguage(lang),
      ),
      ORDER_PAGE_MODES[mode],
    );
  }

  @Post(':mode/print')
  @HttpCode(204)
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '列印現場外帶／貓速通 QR 小單（58×90 mm，送到發票印表機）',
  })
  @ApiQrCardLang()
  printCard(
    @OrganizationId() organizationId: string,
    @Param('mode', new ParseEnumPipe(modeTokenOrderModes))
    mode: ModeTokenOrderMode,
    @I18nLang() lang: string,
  ): Promise<void> {
    return this.qrCardPrintService.enqueueOrderMode(
      organizationId,
      mode,
      toLanguage(lang),
    );
  }
}
