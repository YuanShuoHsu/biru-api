import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const diningTableErrorCodes = [
  'diningTableCombinationNotFound',
  'diningTableCombinationTaken',
  'diningTableHasReservations',
  'diningTableNotFound',
  'diningTableNumberTaken',
  'diningTableNumberUnknown',
  'diningTablePartySizeInvalid',
] as const;

type DiningTableErrorCode = (typeof diningTableErrorCodes)[number];

const errorBody = (
  code: DiningTableErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message: currentI18n()?.t(`common.diningTables.${code}`, { args }) ?? code,
});

export const badRequestError = (
  code: DiningTableErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (
  code: DiningTableErrorCode,
  args?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) =>
  new ConflictException({
    ...extra,
    error: 'Conflict',
    ...errorBody(code, args),
  });

export const notFoundError = (code: DiningTableErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
