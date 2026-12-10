import { BadRequestException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const storeLayoutErrorCodes = [
  'duplicateTableNumber',
  'notFound',
  'tableNumberOutOfRange',
] as const;

type StoreLayoutErrorCode = (typeof storeLayoutErrorCodes)[number];

const errorBody = (
  code: StoreLayoutErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message:
    currentI18n()?.t(`common.storeLayout.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (
  code: StoreLayoutErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const notFoundError = (code: StoreLayoutErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
