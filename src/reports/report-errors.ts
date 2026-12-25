import { BadRequestException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const reportErrorCodes = [
  'rangeInvalid',
  'rangeTooLong',
  'staffMealRosterPdfUnsupportedCharacter',
] as const;

type ReportErrorCode = (typeof reportErrorCodes)[number];

export const badRequestError = (
  code: ReportErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({
    error: 'Bad Request',
    code,
    message: currentI18n()?.t(`common.reports.${code}`, { args }) ?? code,
  });
