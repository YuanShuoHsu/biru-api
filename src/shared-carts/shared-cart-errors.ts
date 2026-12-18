import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const sharedCartErrorCodes = [
  'sharedCartAlreadyCarriedOver',
  'sharedCartApplicantCheckoutLocked',
  'sharedCartCheckoutExpired',
  'sharedCartCheckoutLeaveBlocked',
  'sharedCartCheckoutLocked',
  'sharedCartCheckoutNotFound',
  'sharedCartCodeNotFound',
  'sharedCartEmpty',
  'sharedCartFull',
  'sharedCartItemNotFound',
  'sharedCartItemsChanged',
  'sharedCartItemsFull',
  'sharedCartLimitReached',
  'sharedCartMemberAvatarSignInRequired',
  'sharedCartModeMismatch',
  'sharedCartNotFound',
  'sharedCartParticipantNotFound',
  'sharedCartPending',
  'sharedCartRemoveSelf',
  'sharedCartRequestNotFound',
  'sharedCartRequestsFull',
] as const;

export type SharedCartErrorCode = (typeof sharedCartErrorCodes)[number];

const errorBody = (
  code: SharedCartErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message:
    currentI18n()?.t(`common.sharedCarts.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (code: SharedCartErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (
  code: SharedCartErrorCode,
  args?: Record<string, unknown>,
) => new ConflictException({ error: 'Conflict', ...errorBody(code, args) });

export const forbiddenError = (code: SharedCartErrorCode) =>
  new ForbiddenException({ error: 'Forbidden', ...errorBody(code) });

export const isSharedCartNotFound = (error: unknown) =>
  error instanceof NotFoundException &&
  (error.getResponse() as { code?: unknown }).code === 'sharedCartNotFound';

export const notFoundError = (code: SharedCartErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
