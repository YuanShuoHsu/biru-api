import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { I18nContext } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

export const kitchenStationErrorCodes = [
  'kitchenStationHasPrinter',
  'kitchenStationNameTaken',
  'kitchenStationNotFound',
] as const;

type KitchenStationErrorCode = (typeof kitchenStationErrorCodes)[number];

const errorBody = (code: KitchenStationErrorCode) => ({
  code,
  message:
    I18nContext.current<I18nTranslations>()?.t(
      `common.kitchenStations.${code}`,
    ) ?? code,
});

export const badRequestError = (code: KitchenStationErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: KitchenStationErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: KitchenStationErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
