import { BadRequestException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const promotionErrorCodes = [
  'applicableOrganizationNotFound',
  'currencyMixed',
  'exclusiveTarget',
  'fixedValueNotInteger',
  'notFound',
  'organizationClosed',
  'percentageTooHigh',
  'scheduleInvalid',
  'targetNotFound',
  'targetsRequired',
] as const;

type PromotionErrorCode = (typeof promotionErrorCodes)[number];

const errorBody = (code: PromotionErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.promotions.${code}`) ?? code,
});

export const badRequestError = (code: PromotionErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (code: PromotionErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
