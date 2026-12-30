import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { isUniqueViolation, pgConstraint } from '../common/utils/pg-errors.js';

export const couponErrorCodes = [
  'alreadyClaimed',
  'applicableOrganizationNotFound',
  'codeExists',
  'couponNotFound',
  'currencyMixed',
  'expired',
  'firstPurchaseCompleted',
  'fixedValueNotInteger',
  'grantExpired',
  'grantInactive',
  'grantNotNewCustomer',
  'grantVerificationRequired',
  'heldByOrder',
  'identityUsed',
  'inUse',
  'issueMinSpendRequired',
  'itemScopeExclusiveTarget',
  'itemScopeTargetNotFound',
  'itemScopeTargetsRequired',
  'memberNotFound',
  'memberOnly',
  'minSubtotal',
  'newCustomerOfferUsed',
  'notApplicable',
  'notApplicableHere',
  'notFound',
  'notGrantable',
  'notYetValid',
  'organizationClosed',
  'partnerManaged',
  'perUserLimitReached',
  'percentageTooHigh',
  'pointsOnly',
  'requiredSectionMissing',
  'rewardNewCustomerOnly',
  'scheduleInvalid',
  'systemReserved',
  'usedAsReward',
  'usedUp',
  'verificationRequired',
  'walletOnly',
] as const;

type CouponErrorCode = (typeof couponErrorCodes)[number];

const errorBody = (code: CouponErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(`common.coupons.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (
  code: CouponErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const rethrowCodeExists = (error: unknown): never => {
  if (isUniqueViolation(error) && pgConstraint(error) === 'coupon_code_unique')
    throw badRequestError('codeExists');
  throw error;
};

export const conflictError = (code: CouponErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const forbiddenError = (code: CouponErrorCode) =>
  new ForbiddenException({ error: 'Forbidden', ...errorBody(code) });

export const notFoundError = (code: CouponErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
