import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const menuErrorCodes = [
  'addOnMenuSectionNotFound',
  'addOnNotFound',
  'addOnSelf',
  'addOnTargetAttached',
  'addOnTargetRequired',
  'diningRulesMissing',
  'diningRulesPdfTooLong',
  'eligibleQuantityExceedsDailyLimit',
  'fixedSweetnessLevelRequired',
  'kitchenStationNotFound',
  'kitchenStationWithPrinter',
  'menuItemListed',
  'menuItemModifierGroupNotFound',
  'menuItemNotFound',
  'menuMovedToCatalog',
  'menuNotFound',
  'menuPdfTooLong',
  'menuPdfUnsupportedCharacter',
  'menuSectionNotFound',
  'modifierGroupAttached',
  'modifierGroupNotFound',
  'modifierNotFound',
  'offerExists',
  'offerNotFound',
  'parentSectionDescendant',
  'parentSectionNotFound',
  'parentSectionSelf',
  'priceSetByBrand',
  'printerNotFound',
  'promoDateRangeInvalid',
  'selectionCountInvalid',
] as const;

type MenuErrorCode = (typeof menuErrorCodes)[number];

const errorBody = (code: MenuErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(`common.menus.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (
  code: MenuErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (
  code: MenuErrorCode,
  details?: Record<string, unknown>,
) =>
  new ConflictException({ error: 'Conflict', ...details, ...errorBody(code) });

export const forbiddenError = (code: MenuErrorCode) =>
  new ForbiddenException({ error: 'Forbidden', ...errorBody(code) });

export const notFoundError = (code: MenuErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

// 品牌目錄上線後停用的舊菜單內容端點；PR 9 移除這些端點
export const movedToCatalogError = () =>
  new GoneException({ error: 'Gone', ...errorBody('menuMovedToCatalog') });
