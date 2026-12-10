import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { I18nContext } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

export const inventoryErrorCodes = [
  'idempotencyConflict',
  'ingredientInUse',
  'ingredientNotFound',
  'insufficientStock',
  'inventoryTransactionExportTooLarge',
  'modifierRecipeYieldNotOne',
  'noUnopenedLot',
  'openPackageMissing',
  'openedShelfLifeDaysMissing',
  'openedShelfLifeDaysOnSourcedIngredient',
  'packageRequired',
  'packageUnitIncompatible',
  'priceHistoryNotFound',
  'purchaseFieldsOnSourcedIngredient',
  'purchaseOrderEmailFailed',
  'purchaseOrderIngredientNotSupplied',
  'purchaseOrderItemsMissing',
  'purchaseOrderNotDraft',
  'purchaseOrderNotFound',
  'purchaseOrderPackageMissing',
  'purchaseOrderPdfUnsupportedCharacter',
  'purchaseOrderSourcedIngredient',
  'purchaseOrderStatusConflict',
  'purchaseOrderSupplierMissing',
  'purchaseOrderUnlimitedStock',
  'receiptNotFound',
  'receiptPackageMissing',
  'receiptQuantityRequired',
  'receiptSourcedIngredient',
  'recipeInUseAsSource',
  'recipeIngredientExists',
  'recipeIngredientNotFound',
  'recipeMenuItemAndModifier',
  'recipeMenuItemTaken',
  'recipeModifierTaken',
  'recipeNotFound',
  'recipeYieldUnpaired',
  'shelfLifeDaysOnSourcedIngredient',
  'sourceRecipeHasMenuItem',
  'sourceRecipeHasModifier',
  'sourceRecipeNested',
  'sourceRecipeRequired',
  'sourceRecipeUnitIncompatible',
  'sourceRecipeYieldMissing',
  'supplierNotFound',
  'unlimitedStockOpen',
  'unlimitedStockWaste',
  'wasteExceedsStock',
  'wasteRecipeMissing',
] as const;

type InventoryErrorCode = (typeof inventoryErrorCodes)[number];

const errorBody = (
  code: InventoryErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message:
    I18nContext.current<I18nTranslations>()?.t(`common.inventory.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (
  code: InventoryErrorCode,
  details?: Record<string, unknown>,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({
    error: 'Bad Request',
    ...details,
    ...errorBody(code, args),
  });

export const conflictError = (
  code: InventoryErrorCode,
  details?: Record<string, unknown>,
  args?: Record<string, unknown>,
) =>
  new ConflictException({
    error: 'Conflict',
    ...details,
    ...errorBody(code, args),
  });

export const badGatewayError = (code: InventoryErrorCode) =>
  new BadGatewayException({ error: 'Bad Gateway', ...errorBody(code) });

export const notFoundError = (code: InventoryErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
