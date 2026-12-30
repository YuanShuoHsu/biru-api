import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const quantErrorCodes = [
  'agentConnectExpired',
  'agentNotNeeded',
  'agentTokenInvalid',
  'aiBacktestCostLimitReached',
  'aiBacktestNotFound',
  'aiBacktestNotResumable',
  'aiKeyInvalid',
  'aiKeyMissing',
  'aiRequestClosed',
  'aiRequestNotFound',
  'apiUnavailable',
  'botAlreadyStarted',
  'botCredentialRequired',
  'botNotFound',
  'botNotPionexFuturesGrid',
  'botNotPionexGrid',
  'botNotRunning',
  'botNotSignal',
  'botNotWebhook',
  'botOrderLimitUnsupported',
  'botStillRunning',
  'credentialInvalid',
  'credentialNotFound',
  'dcaInvestmentTooSmall',
  'exchangeError',
  'exchangeRejected',
  'futuresGridInvestmentTooSmall',
  'futuresGridNeutralProfitStop',
  'futuresGridOperationIncomplete',
  'futuresGridStopLimitRequired',
  'futuresLeverageAboveSymbol',
  'futuresPositionMismatch',
  'futuresStrategyPaperOnly',
  'futuresSymbolBusy',
  'futuresSymbolInUse',
  'gridInvestmentTooSmall',
  'gridRangeInvalid',
  'gridSpacingTooSmall',
  'indicatorConditionIncomplete',
  'orderAmountAboveInvestment',
  'orderAmountRejected',
  'orderFieldsFuturesLimit',
  'orderFieldsLimit',
  'orderFieldsMarketBuy',
  'orderFieldsMarketSell',
  'orderNotFound',
  'orderSizeRejected',
  'signalBotLiveOnly',
  'symbolUnknown',
] as const;

export type QuantErrorCode = (typeof quantErrorCodes)[number];

const errorBody = (code: QuantErrorCode, args?: Record<string, unknown>) => ({
  code,
  message:
    currentI18n()?.t(`common.quant.${code}`, {
      args,
    }) ?? code,
});

export const badRequestError = (
  code: QuantErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (code: QuantErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (
  code: QuantErrorCode,
  args?: Record<string, unknown>,
) => new NotFoundException({ error: 'Not Found', ...errorBody(code, args) });

export const serviceUnavailableError = (
  code: QuantErrorCode,
  options?: ErrorOptions,
) =>
  new ServiceUnavailableException(
    { error: 'Service Unavailable', ...errorBody(code) },
    options,
  );

export const unauthorizedError = (code: QuantErrorCode) =>
  new UnauthorizedException({ error: 'Unauthorized', ...errorBody(code) });
