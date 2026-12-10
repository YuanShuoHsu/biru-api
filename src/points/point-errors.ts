import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const pointErrorCodes = [
  'adjustOwnerOnly',
  'adjustSelf',
  'insufficient',
  'notRedeemable',
  'perUserLimitReached',
  'reportMonthNotStarted',
  'settingNotFound',
] as const;

type PointErrorCode = (typeof pointErrorCodes)[number];

const errorBody = (code: PointErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(`common.points.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (code: PointErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const forbiddenError = (
  code: PointErrorCode,
  args?: Record<string, unknown>,
) => new ForbiddenException({ error: 'Forbidden', ...errorBody(code, args) });

export const notFoundError = (code: PointErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
