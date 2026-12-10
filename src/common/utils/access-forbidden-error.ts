import { type ArgumentsHost, ForbiddenException } from '@nestjs/common';

import { currentI18n } from './i18n-literal-args.js';

export const accessForbiddenError = (host?: ArgumentsHost) =>
  new ForbiddenException({
    error: 'Forbidden',
    code: 'forbidden',
    message: currentI18n(host)?.t('common.exceptions.forbidden') ?? 'Forbidden',
  });
