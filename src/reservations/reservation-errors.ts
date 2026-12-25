import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const reservationErrorCodes = [
  'reservationCheckInUnavailable',
  'reservationLimitReached',
  'reservationNotFound',
  'reservationNotModifiable',
  'reservationSameDayExists',
  'reservationSlotFull',
  'reservationSlotUnavailable',
  'reservationSuspended',
  'reservationTableTaken',
  'reservationTableUnknown',
  'reservationTransitionInvalid',
] as const;

export type ReservationErrorCode = (typeof reservationErrorCodes)[number];

const errorBody = (code: ReservationErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.reservations.${code}`) ?? code,
});

export const badRequestError = (code: ReservationErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: ReservationErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const forbiddenError = (
  code: ReservationErrorCode,
  details?: Record<string, unknown>,
) =>
  new ForbiddenException({
    error: 'Forbidden',
    ...details,
    ...errorBody(code),
  });

export const notFoundError = (code: ReservationErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
