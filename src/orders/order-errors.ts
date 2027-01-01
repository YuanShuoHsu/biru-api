import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import type { Language } from '../db/schema/enums.js';

import { orderAccessToken } from './order-access-token.js';
import { paymentUnavailableReasons } from './payment-availability.js';

export const orderErrorCodes = [
  ...paymentUnavailableReasons,
  'contactRequired',
  'driveThruUnavailable',
  'eligibleQuantityExceeded',
  'embeddedPaymentAlreadyRequested',
  'embeddedPaymentUnavailable',
  'idempotencyConflict',
  'inStoreQrCodeRequired',
  'invalidTable',
  'invoicePrinterNotConfigured',
  'invoicePrinterOffline',
  'labelPrinterNotConfigured',
  'labelPrinterOffline',
  'memberEligibleQuantityExceeded',
  'menuChanged',
  'menuItemInsufficientStock',
  'menuItemOptionsInvalid',
  'menuItemUnavailable',
  'menuItemUnavailableAtTime',
  'menuItemUnavailableForMode',
  'modeUnavailableOnTablet',
  'modifierInsufficientStock',
  'modifierUnavailable',
  'modifierUnavailableForMode',
  'notAwaitingPayment',
  'onlinePaymentNotRequired',
  'orderAlreadyPaid',
  'orderAlreadyPlaced',
  'orderDetailNotPrintable',
  'orderExportTooLarge',
  'orderItemNotFound',
  'orderLabelsNotPrintable',
  'orderNotDelivered',
  'orderNotFound',
  'orderQrSecretNeverRotated',
  'orderQrSessionNotFound',
  'orderRefunded',
  'orderReviewLocked',
  'orderReviewNotFound',
  'orderReviewReplyChanged',
  'orderReviewReplyExpired',
  'orderTotalChanged',
  'orderTotalTooLarge',
  'outsideOpeningHours',
  'paymentAttemptsExhausted',
  'paymentContactRequired',
  'paymentPageOutdated',
  'paymentRejected',
  'pickupOutsideOpeningHours',
  'pickupTimeInvalid',
  'pickupTimeUnavailableForMode',
  'pickupTooCloseToClosing',
  'pickupTooFarAhead',
  'pickupTooSoon',
  'prepaidQuantityInvalid',
  'prepaidTicketMembersOnly',
  'prepaidTicketStoreUnavailable',
  'prepaidTicketsInsufficient',
  'qrCardPdfTooLong',
  'qrCardPdfUnsupportedCharacter',
  'staffBenefitUsed',
  'statusChanged',
  'tableNumberOutOfRange',
  'unpaidLimitedOrder',
] as const;

export type OrderErrorCode = (typeof orderErrorCodes)[number];

const errorBody = (code: OrderErrorCode, args?: Record<string, unknown>) => ({
  code,
  message: currentI18n()?.t(`common.orders.${code}`, { args }) ?? code,
});

export const badRequestError = (
  code: OrderErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (
  code: OrderErrorCode,
  args?: Record<string, unknown>,
) => new ConflictException({ error: 'Conflict', ...errorBody(code, args) });

export const notFoundError = (code: OrderErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

/** 沒收到回應的那次其實已經成立；拿著同一把鍵的就是下單的裝置，所以一併給看訂單的憑證 */
export const orderAlreadyPlacedError = (orderId: string) =>
  new ConflictException({
    error: 'Conflict',
    ...errorBody('orderAlreadyPlaced'),
    accessToken: orderAccessToken(orderId),
    orderId,
  });

export const unpaidLimitedOrderError = (
  { id, paymentDeadline }: { id: string; paymentDeadline: Date },
  lang: Language,
) =>
  new ConflictException({
    error: 'Conflict',
    ...errorBody('unpaidLimitedOrder', {
      time: new Intl.DateTimeFormat(lang, {
        hourCycle: 'h23',
        timeStyle: 'short',
        timeZone: PLATFORM_TIMEZONE,
      }).format(paymentDeadline),
    }),
    orderId: id,
  });
