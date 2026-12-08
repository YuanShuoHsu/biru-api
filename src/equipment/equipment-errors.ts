import { BadRequestException, NotFoundException } from '@nestjs/common';

import { I18nContext } from 'nestjs-i18n';

import { isForeignKeyViolation } from '../common/utils/pg-errors.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

export const equipmentErrorCodes = [
  'equipmentMaintenanceInFuture',
  'equipmentMaintenanceTaskNotFound',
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
  (code: EquipmentErrorCode) =>
  (error: unknown): never => {
    if (isForeignKeyViolation(error)) throw notFoundError(code);
    throw error;
  };
