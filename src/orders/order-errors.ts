import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

import { paymentUnavailableReasons } from './payment-availability.js';

export const orderErrorCodes = [
  ...paymentUnavailableReasons,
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
