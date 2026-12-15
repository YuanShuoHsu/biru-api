import { type ArgumentsHost, ForbiddenException } from '@nestjs/common';

import { currentI18n } from './i18n-literal-args.js';

export const twoFactorRequiredError = (
  host?: ArgumentsHost,
  message = currentI18n(host)?.t('common.exceptions.twoFactorRequired'),
) =>
  new ForbiddenException({
    error: 'Forbidden',
    code: 'twoFactorRequired',
    message: message ?? 'Two-step verification is required',
  });
