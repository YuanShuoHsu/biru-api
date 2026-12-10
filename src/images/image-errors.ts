import { BadRequestException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const imageErrorCodes = [
  'imageFileInvalid',
  'imageUrlNotAllowed',
] as const;

type ImageErrorCode = (typeof imageErrorCodes)[number];

export const badRequestError = (code: ImageErrorCode) =>
  new BadRequestException({
    error: 'Bad Request',
    code,
    message: currentI18n()?.t(`common.images.${code}`) ?? code,
  });
