import {
  type ArgumentsHost,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { currentI18n } from './i18n-literal-args.js';

export const organizationClosedError = () =>
  new ConflictException({
    error: 'Conflict',
    code: 'organizationClosed',
    message:
      currentI18n()?.t('common.exceptions.organizationClosed') ??
      'This store is closed.',
  });

export const organizationReadOnlyError = (host?: ArgumentsHost) =>
  new ForbiddenException({
    error: 'Forbidden',
    code: 'organizationReadOnly',
    message:
      currentI18n(host)?.t('common.exceptions.organizationReadOnly') ??
      'This store is closed. Its data is read-only.',
  });

export const organizationHasOpenWorkError = (
  orders: number,
  unreconciledOrders: number,
  tickets: number,
) =>
  new ConflictException({
    error: 'Conflict',
    code: 'organizationHasOpenWork',
    message:
      currentI18n()?.t('common.exceptions.organizationHasOpenWork', {
        args: { orders, unreconciledOrders, tickets },
      }) ??
      'Complete or cancel open orders and waitlist tickets, and wait for unconfirmed payments to be checked, first.',
  });
