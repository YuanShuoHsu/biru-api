import { BadRequestException } from '@nestjs/common';

import { I18nContext } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

export const imageErrorCodes = [
  'imageFileInvalid',
  'imageUrlNotAllowed',
] as const;

type ImageErrorCode = (typeof imageErrorCodes)[number];

export const badRequestError = (code: ImageErrorCode) =>
  new BadRequestException({
    error: 'Bad Request',
    code,
    message:
      I18nContext.current<I18nTranslations>()?.t(`common.images.${code}`) ??
      code,
  });
