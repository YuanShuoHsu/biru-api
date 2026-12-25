import { ConflictException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const deletedRecordErrorCodes = [
  'batchNotFound',
  'restoreCatalogMediaInvalid',
  'restoreCatalogOptionsInvalid',
  'restoreConflict',
  'restoreInvalid',
  'restoreMissingReference',
  'restoreRevokedPlatformAdmin',
] as const;

type DeletedRecordErrorCode = (typeof deletedRecordErrorCodes)[number];

const errorBody = (code: DeletedRecordErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.deletedRecords.${code}`) ?? code,
});

export const conflictError = (code: DeletedRecordErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: DeletedRecordErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
