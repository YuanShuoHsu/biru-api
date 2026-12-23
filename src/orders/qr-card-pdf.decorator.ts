import { applyDecorators, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces, ApiQuery } from '@nestjs/swagger';

import { languagesEnum } from '../db/schema/enums.js';

export const ApiQrCardLang = () =>
  ApiQuery({
    name: 'lang',
    enum: languagesEnum.enumValues,
    required: false,
    description: '未帶或不支援時依 x-lang、Accept-Language',
  });

export const ApiQrCardPdf = () =>
  applyDecorators(
    ApiQrCardLang(),
    ApiProduces('application/pdf'),
    ApiOkResponse({ schema: { type: 'string', format: 'binary' } }),
  );

export const qrCardPdfFile = (pdf: Buffer, name: string) =>
  new StreamableFile(pdf, {
    type: 'application/pdf',
    disposition: `inline; filename="${name}.pdf"`,
  });
