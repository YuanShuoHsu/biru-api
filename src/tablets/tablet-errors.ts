import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const tabletErrorCodes = [
  'tabletPairingCodeInvalid',
  'tabletPairingNotFound',
  'tabletNotFound',
  'tabletNotPaired',
  'tabletPurposeNotAllowed',
  'tabletMemberGrantInvalid',
  'tabletMemberGrantCartChanged',
  'tabletMemberApprovalNotFound',
] as const;

type TabletErrorCode = (typeof tabletErrorCodes)[number];

const errorBody = (code: TabletErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.tablets.${code}`) ?? code,
});

export const badRequestError = (
  code: Extract<
    TabletErrorCode,
    'tabletMemberGrantInvalid' | 'tabletMemberGrantCartChanged'
  >,
) => new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (
  code: Extract<
    TabletErrorCode,
    | 'tabletPairingCodeInvalid'
    | 'tabletPairingNotFound'
    | 'tabletNotFound'
    | 'tabletMemberApprovalNotFound'
  >,
) => new NotFoundException({ error: 'Not Found', ...errorBody(code) });

export const tabletNotPairedError = () =>
  new UnauthorizedException({
    error: 'Unauthorized',
    ...errorBody('tabletNotPaired'),
  });

export const tabletPurposeNotAllowedError = () =>
  new ForbiddenException({
    error: 'Forbidden',
    ...errorBody('tabletPurposeNotAllowed'),
  });
