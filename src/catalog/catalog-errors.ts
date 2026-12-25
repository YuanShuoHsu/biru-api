import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const catalogErrorCodes = [
  'catalogItemAddOnOwnerMismatch',
  'catalogItemAddOnSelf',
  'catalogItemAddOnTargetIsCombo',
  'catalogItemAddOnTargetNotFound',
  'catalogItemAddOnTargetRequired',
  'catalogItemComboChoiceOwnerMismatch',
  'catalogItemComboChoiceSelf',
  'catalogItemComboChoiceTargetIsCombo',
  'catalogItemComboChoiceTargetNotFound',
  'catalogItemComboChoiceTargetRequired',
  'catalogItemComboChoicesTooFew',
  'catalogItemComboGroupNotFound',
  'catalogItemComboReferenced',
  'catalogItemDiscontinued',
  'catalogItemExcludedModifierOwnerMismatch',
  'catalogItemFixedSpiceLevelAdjustable',
  'catalogItemHasPrepaidPlan',
  'catalogItemListed',
  'catalogItemModifierGroupOwnerMismatch',
  'catalogItemNotFound',
  'catalogItemRecommendedSpiceLevelUnavailable',
  'catalogItemSectionOwnerMismatch',
  'catalogItemSpiceLevelConflict',
  'catalogLocalItemsDisabled',
  'catalogMediaCoverRequired',
  'catalogModifierGroupHasFixedSpiceItem',
  'catalogModifierGroupInUse',
  'catalogModifierGroupLinked',
  'catalogModifierGroupNotFound',
  'catalogModifierInUse',
  'catalogModifierNotFound',
  'catalogModifierReferencedByRules',
  'catalogModifierRuleInvalid',
  'catalogModifierRuleOwnerMismatch',
  'catalogModifierSpiceLevelRecommended',
  'catalogModifierSpiceLevelTaken',
  'catalogModifiersTooFew',
  'catalogPromotionBlocked',
  'catalogSectionHasItems',
  'catalogSectionHasSubsections',
  'catalogSectionNotFound',
  'parentCatalogSectionDescendant',
  'parentCatalogSectionNotFound',
  'parentCatalogSectionOwnerMismatch',
  'parentCatalogSectionSelf',
] as const;

export type CatalogErrorCode = (typeof catalogErrorCodes)[number];

const errorBody = (code: CatalogErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(`common.catalog.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (code: CatalogErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (
  code: CatalogErrorCode,
  details?: Record<string, unknown>,
  args?: Record<string, unknown>,
) =>
  new ConflictException({
    error: 'Conflict',
    ...details,
    ...errorBody(code, args),
  });

export const notFoundError = (code: CatalogErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

export const forbiddenError = (code: CatalogErrorCode) =>
  new ForbiddenException({ error: 'Forbidden', ...errorBody(code) });
