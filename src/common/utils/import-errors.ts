import { BadRequestException } from '@nestjs/common';

import { currentI18n } from './i18n-literal-args.js';

export const importErrorCodes = [
  'importCatalogSectionNotFound',
  'importColumnCountMismatch',
  'importFileInvalid',
  'importFileMalformed',
  'importFileNotUtf8',
  'importIngredientAmbiguous',
  'importIngredientDuplicated',
  'importIngredientLineInvalid',
  'importIngredientNotFound',
  'importIngredientPurchased',
  'importInstructionCountMismatch',
  'importInventoryLevelOnUpdate',
  'importModifierAmbiguous',
  'importModifierDuplicated',
  'importModifierGroupAmbiguous',
  'importModifierGroupNotFound',
  'importModifierNotFound',
  'importNameAmbiguous',
  'importNameDuplicated',
  'importRecipeNotFound',
  'importRowsInvalid',
  'importSupplierNotFound',
  'importUnitCodeOnUpdate',
  'importUnlimitedStockRecount',
  'importValueInvalid',
  'importValueNotAllowed',
  'importValueRequired',
] as const;

export type ImportErrorCode = (typeof importErrorCodes)[number];

export const importMessage = (
  code: ImportErrorCode,
  args?: Record<string, unknown>,
) => currentI18n()?.t(`common.imports.${code}`, { args }) ?? code;

export const importBadRequestError = (
  code: ImportErrorCode,
  details?: Record<string, unknown>,
) =>
  new BadRequestException({
    error: 'Bad Request',
    ...details,
    code,
    message: importMessage(code),
  });
