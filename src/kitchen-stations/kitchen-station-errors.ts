import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const kitchenStationErrorCodes = [
  'kitchenStationHasPrinter',
  'kitchenStationNameTaken',
  'kitchenStationNotFound',
] as const;

type KitchenStationErrorCode = (typeof kitchenStationErrorCodes)[number];

const errorBody = (code: KitchenStationErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.kitchenStations.${code}`) ?? code,
});

export const badRequestError = (code: KitchenStationErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: KitchenStationErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: KitchenStationErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
