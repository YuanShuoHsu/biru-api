import {
  type ArgumentsHost,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type { Organization } from '../../db/schema/organizations.js';

import { currentI18n } from './i18n-literal-args.js';
import { isComingSoon } from './organization-opening.js';

export const organizationClosedError = () =>
  new ConflictException({
    error: 'Conflict',
    code: 'organizationClosed',
    message:
      currentI18n()?.t('common.exceptions.organizationClosed') ??
      'This store is closed.',
  });

export const organizationComingSoonError = () =>
  new ConflictException({
    error: 'Conflict',
    code: 'organizationComingSoon',
    message:
      currentI18n()?.t('common.exceptions.organizationComingSoon') ??
      'This store has not opened yet.',
  });

export const assertOrganizationServing = (
  org: Pick<Organization, 'closedAt' | 'comingSoon' | 'openingDate'>,
): void => {
  if (org.closedAt) throw organizationClosedError();
  if (isComingSoon(org, new Date())) throw organizationComingSoonError();
};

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
  reservations: number,
) =>
  new ConflictException({
    error: 'Conflict',
    code: 'organizationHasOpenWork',
    message:
      currentI18n()?.t('common.exceptions.organizationHasOpenWork', {
        args: { orders, unreconciledOrders, tickets, reservations },
      }) ??
      'Complete or cancel open orders, waitlist tickets and reservations, and wait for unconfirmed payments to be checked, first.',
  });
