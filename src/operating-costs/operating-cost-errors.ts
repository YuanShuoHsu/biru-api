import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const operatingCostErrorCodes = [
  'operatingCostExists',
  'operatingCostNotFound',
  'personnelInputTax',
] as const;

type OperatingCostErrorCode = (typeof operatingCostErrorCodes)[number];

const errorBody = (code: OperatingCostErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.operatingCosts.${code}`) ?? code,
});

export const notFoundError = (code: OperatingCostErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

export const conflictError = (code: OperatingCostErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const badRequestError = (code: OperatingCostErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });
