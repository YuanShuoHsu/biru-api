import { NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const tabletErrorCodes = [
  'tabletPairingCodeInvalid',
  'tabletPairingNotFound',
] as const;

type TabletErrorCode = (typeof tabletErrorCodes)[number];

export const notFoundError = (code: TabletErrorCode) =>
  new NotFoundException({
    error: 'Not Found',
    code,
    message: currentI18n()?.t(`common.tablets.${code}`) ?? code,
  });
