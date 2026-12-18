import { NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const storePhotoErrorCodes = ['storePhotoNotFound'] as const;

type StorePhotoErrorCode = (typeof storePhotoErrorCodes)[number];

export const notFoundError = (code: StorePhotoErrorCode) =>
  new NotFoundException({
    error: 'Not Found',
    code,
    message: currentI18n()?.t(`common.storePhotos.${code}`) ?? code,
  });
