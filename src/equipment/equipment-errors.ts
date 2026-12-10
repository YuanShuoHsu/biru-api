import { BadRequestException, NotFoundException } from '@nestjs/common';

import { I18nContext } from 'nestjs-i18n';

import {
  isForeignKeyViolation,
  pgConstraint,
} from '../common/utils/pg-errors.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

export const equipmentErrorCodes = [
  'equipmentMaintenanceInFuture',
  'equipmentMaintenanceIntervalRequired',
  'equipmentMaintenanceMenuItemsRequired',
  'equipmentMaintenanceTaskNotFound',
  'equipmentMenuItemNotFound',
  'equipmentNotFound',
] as const;

type EquipmentErrorCode = (typeof equipmentErrorCodes)[number];

const errorBody = (code: EquipmentErrorCode) => ({
  code,
  message:
    I18nContext.current<I18nTranslations>()?.t(`common.equipment.${code}`) ??
    code,
});

export const badRequestError = (code: EquipmentErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const notFoundError = (code: EquipmentErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

export const notFoundOnForeignKeyViolation =
  (code: EquipmentErrorCode, constraint: string) =>
  (error: unknown): never => {
    if (isForeignKeyViolation(error) && pgConstraint(error) === constraint)
      throw notFoundError(code);
    throw error;
  };
