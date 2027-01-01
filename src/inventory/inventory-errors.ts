import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type { ImportRowErrorDto } from '../common/dto/csv-import.dto.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const inventoryErrorCodes = [
  'idempotencyConflict',
  'incidentActionRequired',
  'incidentNotFound',
  'incidentTargetRequired',
  'ingredientInTransit',
  'ingredientInUse',
  'ingredientNotFound',
  'inventoryTransactionExportTooLarge',
  'labelsOnSourcedIngredient',
  'lotAlreadyHeld',
  'lotEmpty',
  'lotNotFound',
  'lotNotHeld',
  'modifierRecipeYieldNotOne',
  'noUnopenedLot',
  'openPackageMissing',
  'openedShelfLifeDaysMissing',
  'openedShelfLifeDaysOnSourcedIngredient',
  'packageRequired',
  'packageUnitIncompatible',
  'pieceUnitNotGram',
  'pieceUnpaired',
  'orderNotFound',
  'priceHistoryNotFound',
  'purchaseFieldsOnSourcedIngredient',
  'purchaseOrderEmailFailed',
  'purchaseOrderIngredientNotSupplied',
  'purchaseOrderItemsMissing',
  'purchaseOrderModified',
  'purchaseOrderNotDraft',
  'purchaseOrderNotFound',
  'purchaseOrderNotReceivable',
  'purchaseOrderPackageMissing',
  'purchaseOrderPdfUnsupportedCharacter',
  'purchaseOrderSourcedIngredient',
  'purchaseOrderStatusConflict',
  'purchaseOrderSupplierMissing',
  'purchaseOrderUnlimitedStock',
  'receiptNotFound',
  'receiptPackageMissing',
  'receiptPriceSupplierMismatch',
  'receiptQuantityRequired',
  'receiptSourcedIngredient',
  'receiptSupplierMismatch',
  'recipeInUseAsPackaging',
  'recipeInUseAsSource',
  'recipeIngredientExists',
  'recipeIngredientNotFound',
  'recipeMenuItemAndModifier',
  'recipeMenuItemTaken',
  'recipeModifierTaken',
  'recipeNotFound',
  'recipePdfUnsupportedCharacter',
  'recipeYieldUnpaired',
  'shelfLifeDaysOnSourcedIngredient',
  'sourceRecipeHasMenuItem',
  'sourceRecipeHasModifier',
  'sourceRecipeNested',
  'sourceRecipeRequired',
  'sourceRecipeUnitIncompatible',
  'sourceRecipeYieldMissing',
  'submissionIdempotencyConflict',
  'supplierBillDueOnMissing',
  'supplierBillFilingPeriodInvalid',
  'supplierBillInvoiceDuplicated',
  'supplierBillInvoiceIncomplete',
  'supplierBillInvoiceRequired',
  'supplierBillModified',
  'supplierBillNotFound',
  'supplierBillReceiptUnavailable',
  'supplierBillTaxExceedsTotal',
  'supplierHasBills',
  'supplierNotFound',
  'takeawayPackagingRecipeBound',
  'transferIdempotencyConflict',
  'transferIngredientRequired',
  'transferItemsIncomplete',
  'transferLotInsufficient',
  'transferNotFound',
  'transferNotInTransit',
  'transferQuantityExceeded',
  'transferSameStore',
  'transferShortageReasonRequired',
  'transferStoreUnavailable',
  'transferUnitMismatch',
  'unitCodeWithHeldLot',
  'unlimitedStockHold',
  'unlimitedStockOpen',
  'unlimitedStockTransfer',
  'unlimitedStockWaste',
  'wasteRecipeMissing',
] as const;

export type InventoryErrorCode = (typeof inventoryErrorCodes)[number];

export const inventoryErrorMessage = (
  code: InventoryErrorCode,
  args?: Record<string, unknown>,
) => currentI18n()?.t(`common.inventory.${code}`, { args }) ?? code;

export const inventoryRowError = (
  code: InventoryErrorCode,
  column: string,
): ImportRowErrorDto => ({
  column,
  code,
  message: inventoryErrorMessage(code),
});

const errorBody = (
  code: InventoryErrorCode,
  args?: Record<string, unknown>,
) => ({ code, message: inventoryErrorMessage(code, args) });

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
