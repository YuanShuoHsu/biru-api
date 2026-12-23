import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const prepaidPlanErrorCodes = [
  'catalogItemDiscontinued',
  'catalogItemNotFound',
  'comboUnsupported',
  'inUse',
  'notFound',
  'unavailable',
] as const;

type PrepaidPlanErrorCode = (typeof prepaidPlanErrorCodes)[number];

const errorBody = (code: PrepaidPlanErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.prepaidPlans.${code}`) ?? code,
});

export const badRequestError = (code: PrepaidPlanErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: PrepaidPlanErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: PrepaidPlanErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
