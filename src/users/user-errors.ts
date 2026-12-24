import { BadRequestException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const userErrorCodes = [
  'cannotResetOwnTwoFactor',
  'nothingToReset',
  'userNotFound',
] as const;

type UserErrorCode = (typeof userErrorCodes)[number];

const errorBody = (code: UserErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.users.${code}`) ?? code,
});

export const badRequestError = (code: UserErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (code: UserErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
