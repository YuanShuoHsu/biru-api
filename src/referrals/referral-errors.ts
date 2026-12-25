import { BadRequestException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const referralErrorCodes = [
  'alreadyReferred',
  'circular',
  'codeNotFound',
  'couponUnavailable',
  'disabled',
  'ownCode',
  'referredCouponShared',
  'referredCouponNotNewCustomerOnly',
] as const;

type ReferralErrorCode = (typeof referralErrorCodes)[number];

const errorBody = (code: ReferralErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.referrals.${code}`) ?? code,
});

export const badRequestError = (code: ReferralErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (code: ReferralErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
