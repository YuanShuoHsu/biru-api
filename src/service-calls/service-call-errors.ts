import { ConflictException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const serviceCallErrorCodes = [
  'serviceCallAlreadyAccepted',
  'serviceCallCooldown',
  'serviceCallEnded',
  'serviceCallNotFound',
  'serviceCallStoreClosed',
  'serviceCallTableRequired',
] as const;

type ServiceCallErrorCode = (typeof serviceCallErrorCodes)[number];

const errorBody = (code: ServiceCallErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.serviceCalls.${code}`) ?? code,
});

export const conflictError = (code: ServiceCallErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: ServiceCallErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
