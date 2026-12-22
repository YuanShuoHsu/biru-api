import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const orderErrorCodes = [
  'cashUnavailableForMode',
  'cupAlreadyReceived',
  'eligibleQuantityExceeded',
  'embeddedPaymentAlreadyRequested',
  'embeddedPaymentUnavailable',
  'idempotencyConflict',
  'inStoreQrCodeRequired',
  'invalidTable',
  'invoicePrinterNotConfigured',
  'invoicePrinterOffline',
  'memberEligibleQuantityExceeded',
  'menuChanged',
  'menuItemInsufficientStock',
  'menuItemOptionsInvalid',
  'menuItemUnavailable',
  'menuItemUnavailableAtTime',
  'menuItemUnavailableForMode',
  'modifierInsufficientStock',
  'modifierUnavailable',
  'modifierUnavailableForMode',
  'notAwaitingPayment',
  'notOwnCupItem',
  'onlinePaymentNotRequired',
  'orderAlreadyPaid',
  'orderDetailNotPrintable',
  'orderExportTooLarge',
  'orderItemNotFound',
  'orderItemRefunded',
  'orderNotDelivered',
  'orderNotFound',
  'orderQrSecretNeverRotated',
  'orderQrSessionNotFound',
  'orderReviewLocked',
  'orderReviewNotFound',
  'orderReviewReplyExpired',
  'orderTotalTooLarge',
  'paymentAttemptsExhausted',
  'paymentContactRequired',
  'paymentRejected',
  'pickupOutsideOpeningHours',
  'pickupTimeInvalid',
  'pickupTimeUnavailableForMode',
  'pickupTooCloseToClosing',
  'pickupTooFarAhead',
  'pickupTooSoon',
  'qrCardPdfTooLong',
  'qrCardPdfUnsupportedCharacter',
  'statusChanged',
  'tableNumberOutOfRange',
] as const;

export const orderTicketErrorCodes = [
  'noPrinter',
  'notReprintable',
  'printJobResolved',
  'printerBusy',
  'printerNameTaken',
] as const;

type OrderTicketErrorCode = (typeof orderTicketErrorCodes)[number];

type OrderErrorCode = (typeof orderErrorCodes)[number] | OrderTicketErrorCode;

const isTicketCode = (code: OrderErrorCode): code is OrderTicketErrorCode =>
  orderTicketErrorCodes.some((ticketCode) => ticketCode === code);

const errorBody = (code: OrderErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(
      isTicketCode(code)
        ? `common.orderTickets.${code}`
        : `common.orders.${code}`,
      { args },
    ) ?? code,
});

export const badRequestError = (
  code: OrderErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (code: OrderErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: OrderErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
