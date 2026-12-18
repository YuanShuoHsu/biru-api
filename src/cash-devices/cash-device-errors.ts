import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const cashDeviceErrorCodes = [
  'cashDeviceCollectionEmpty',
  'cashDeviceInactive',
  'cashDeviceInUse',
  'cashDeviceNotFound',
  'cashDeviceRefillEmpty',
  'idempotencyConflict',
] as const;

type CashDeviceErrorCode = (typeof cashDeviceErrorCodes)[number];

const errorBody = (code: CashDeviceErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.cashDevices.${code}`) ?? code,
});

export const badRequestError = (code: CashDeviceErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (code: CashDeviceErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

export const conflictError = (code: CashDeviceErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });
