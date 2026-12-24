import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const waitlistErrorCodes = [
  'waitlistClosed',
  'waitlistCutoff',
  'waitlistDisabled',
  'waitlistGroupChanged',
  'waitlistGroupsInUse',
  'waitlistGroupsInvalid',
  'waitlistIdempotencyConflict',
  'waitlistPartySizeUnavailable',
  'waitlistPhoneInQueue',
  'waitlistQrRequired',
  'waitlistQrSessionNotFound',
  'waitlistReservedToday',
  'waitlistTicketNotFound',
  'waitlistTicketOffBoard',
  'waitlistTransitionInvalid',
] as const;

export type WaitlistErrorCode = (typeof waitlistErrorCodes)[number];

export type WaitlistAudience = 'guest' | 'staff';

const errorBody = (code: WaitlistErrorCode, audience: WaitlistAudience) => ({
  code,
  message: currentI18n()?.t(`common.waitlist.${audience}.${code}`) ?? code,
});

export const badRequestError = (
  code: WaitlistErrorCode,
  audience: WaitlistAudience,
) =>
  new BadRequestException({
    error: 'Bad Request',
    ...errorBody(code, audience),
  });

export const conflictError = (
  code: WaitlistErrorCode,
  audience: WaitlistAudience,
  details?: Record<string, unknown>,
) =>
  new ConflictException({
    error: 'Conflict',
    ...details,
    ...errorBody(code, audience),
  });

export const notFoundError = (
  code: WaitlistErrorCode,
  audience: WaitlistAudience,
) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code, audience) });
