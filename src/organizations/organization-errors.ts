import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const organizationErrorCodes = [
  'memberNotFound',
  'notJoinedAsPlatformAdmin',
  'openingDateRequiresComingSoon',
  'openingHasPickupOrders',
  'openingHasReservations',
  'showcaseJoinedAsPlatformAdmin',
  'showcaseOpenSelfOnly',
  'specialHoursEnded',
  'specialHoursInvalidRange',
  'specialHoursNotFound',
  'specialHoursOverlap',
  'specialHoursTooLong',
] as const;

type OrganizationErrorCode = (typeof organizationErrorCodes)[number];

const errorBody = (
  code: OrganizationErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message:
    currentI18n()?.t(`common.organizations.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (code: OrganizationErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (
  code: OrganizationErrorCode,
  args?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) =>
  new ConflictException({
    ...extra,
    error: 'Conflict',
    ...errorBody(code, args),
  });

export const forbiddenError = (code: OrganizationErrorCode) =>
  new ForbiddenException({ error: 'Forbidden', ...errorBody(code) });

export const notFoundError = (code: OrganizationErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
