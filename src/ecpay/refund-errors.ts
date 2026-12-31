import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const refundErrorCodes = [
  'alreadyRefunded',
  'autoCaptureInProgress',
  'cancelDeadlinePassed',
  'cancelFailed',
  'cardRefundUnavailable',
  'invalidAmount',
  'invoiceRetryUnavailable',
  'itemNotInOrder',
  'noEcpayTransaction',
  'notCancellable',
  'notPaid',
  'notRefundable',
  'nothingToRefund',
  'paymentNotAwaitingRefund',
  'paymentResultUnknown',
  'prepaidRefundFailed',
  'prepaidRefundLimitReached',
  'prepaidRefundManual',
  'prepaidRefundRejected',
  'prepaidTicketsIssuing',
  'quantityExceeded',
  'resultUnknown',
  'selfCancelLimitReached',
] as const;

export type RefundErrorCode = (typeof refundErrorCodes)[number];

const errorBody = (code: RefundErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(`common.refunds.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (
  code: RefundErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (
  code: RefundErrorCode,
  args?: Record<string, unknown>,
) => new ConflictException({ error: 'Conflict', ...errorBody(code, args) });

export const serviceUnavailableError = (code: RefundErrorCode) =>
  new ServiceUnavailableException({
    error: 'Service Unavailable',
    ...errorBody(code),
  });
