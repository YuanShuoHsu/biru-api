import { BadRequestException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const memberBarcodeErrorCodes = [
  'memberBarcodeInvalid',
  'memberBarcodeExpired',
  'memberBarcodeUsed',
] as const;

type MemberBarcodeErrorCode = (typeof memberBarcodeErrorCodes)[number];

export const badRequestError = (code: MemberBarcodeErrorCode) =>
  new BadRequestException({
    error: 'Bad Request',
    code,
    message: currentI18n()?.t(`common.memberBarcodes.${code}`) ?? code,
  });
