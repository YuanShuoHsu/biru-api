import { BadRequestException, NotFoundException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';
import {
  isForeignKeyViolation,
  pgConstraint,
} from '../common/utils/pg-errors.js';

export const equipmentErrorCodes = [
  'equipmentMaintenanceInFuture',
  'equipmentMaintenanceIntervalRequired',
  'equipmentMaintenanceLogNotFound',
  'equipmentMaintenanceMenuItemsRequired',
  'equipmentMaintenanceTaskNotFound',
  'equipmentMenuItemNotFound',
  'equipmentNotFound',
] as const;

type EquipmentErrorCode = (typeof equipmentErrorCodes)[number];

const errorBody = (code: EquipmentErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.equipment.${code}`) ?? code,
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
