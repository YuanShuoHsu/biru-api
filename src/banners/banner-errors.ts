import { BadRequestException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const bannerErrorCodes = ['bannerNotFound', 'scheduleInvalid'] as const;

type BannerErrorCode = (typeof bannerErrorCodes)[number];

const errorBody = (code: BannerErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.banners.${code}`) ?? code,
});

export const badRequestError = (code: BannerErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (code: BannerErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
