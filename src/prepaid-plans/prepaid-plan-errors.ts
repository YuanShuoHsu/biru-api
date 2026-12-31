import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const prepaidPlanErrorCodes = [
  'catalogItemDiscontinued',
  'catalogItemNotFound',
  'inUse',
  'invoiceOrganizationInvalid',
  'notFound',
  'planChanged',
  'purchasePaused',
  'setQuantityExceeded',
  'unavailable',
] as const;

type PrepaidPlanErrorCode = (typeof prepaidPlanErrorCodes)[number];

const errorBody = (
  code: PrepaidPlanErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message: currentI18n()?.t(`common.prepaidPlans.${code}`, { args }) ?? code,
});

export const badRequestError = (
  code: PrepaidPlanErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (code: PrepaidPlanErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: PrepaidPlanErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
