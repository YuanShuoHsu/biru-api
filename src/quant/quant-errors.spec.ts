import { readFileSync } from 'node:fs';

import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';

import { languagesEnum } from '../db/schema/enums.js';

import {
  badRequestError,
  notFoundError,
  quantErrorCodes,
  serviceUnavailableError,
} from './quant-errors.js';

const messagesOf = (language: string): Record<string, unknown> =>
  (
    JSON.parse(readFileSync(`src/i18n/${language}/common.json`, 'utf8')) as {
      quant: Record<string, unknown>;
    }
  ).quant;

describe('quantErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const messages = messagesOf(language);

    for (const code of quantErrorCodes)
      expect(messages[code], code).toEqual(expect.stringMatching(/\S/));
  });
});

describe('badRequestError', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('回應帶代碼與帶參數翻譯的訊息', () => {
    const t = vi.fn(
      (key: string, options?: { args?: object }) =>
        `translated:${key}:${JSON.stringify(options?.args)}`,
    );
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t,
    } as unknown as I18nContext);
    const args = { message: 'Insufficient balance' };

    const error = badRequestError('exchangeRejected', args);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toEqual({
      code: 'exchangeRejected',
      error: 'Bad Request',
      message: `translated:common.quant.exchangeRejected:${JSON.stringify(args)}`,
    });
  });

  it('沒有請求語系時以代碼當訊息', () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue(undefined);

    expect(badRequestError('botNotFound').getResponse()).toMatchObject({
      code: 'botNotFound',
      message: 'botNotFound',
    });
  });
});

describe('notFoundError／serviceUnavailableError', () => {
  beforeEach(() => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string, options?: { args?: Record<string, unknown> }) =>
        options?.args ? `${key}:${JSON.stringify(options.args)}` : key,
    } as unknown as I18nContext);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('找不到交易對時回 404，訊息帶交易對', () => {
    const error = notFoundError('symbolUnknown', { symbol: 'BTC_USDT' });

    expect(error).toBeInstanceOf(NotFoundException);
    expect(error.getResponse()).toEqual({
      code: 'symbolUnknown',
      error: 'Not Found',
      message: 'common.quant.symbolUnknown:{"symbol":"BTC_USDT"}',
    });
  });

  it('引擎沒有在執行這個機器人時回 503 並帶代碼', () => {
    const error = serviceUnavailableError('botNotRunning');

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getResponse()).toEqual({
      code: 'botNotRunning',
      error: 'Service Unavailable',
      message: 'common.quant.botNotRunning',
    });
  });
});
