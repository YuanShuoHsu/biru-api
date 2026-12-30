import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const partnerErrorCodes = [
  'alreadyPaid',
  'codeNotFound',
  'commissionPlanInUse',
  'commissionPlanNotFound',
  'currencyUnsupported',
  'fixedValueNotInteger',
  'hasCodes',
  'notFound',
  'nothingToPay',
  'notPaid',
  'paidOnInFuture',
  'payrollRuleSetMissing',
  'percentageTooHigh',
  'resultsLinkInvalid',
  'settlementNotFound',
] as const;

type PartnerErrorCode = (typeof partnerErrorCodes)[number];

const errorBody = (code: PartnerErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.partners.${code}`) ?? code,
});

export const badRequestError = (code: PartnerErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: PartnerErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: PartnerErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
