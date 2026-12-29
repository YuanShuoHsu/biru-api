import { of, throwError } from 'rxjs';

import { BRAND_CREDENTIALS } from '../../../test/ecpay-merchants.js';

import { EcpayBaseService } from './ecpay-base.service.js';
import {
  EcpayDoActionService,
  EcpayResultUnknownError,
} from './ecpay-do-action.service.js';
import { EcpayQueryCreditDetailService } from './ecpay-query-credit-detail.service.js';
import {
  EcpayQueryTradeInfoService,
  EcpayRateLimitedError,
} from './ecpay-query-trade-info.service.js';

import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';
import { AxiosError, type AxiosResponse } from 'axios';

const post = vi.fn();
const http = { post } as unknown as HttpService;
const configOf = (mode: 'Production' | 'Test') => {
  const get = (key: string) =>
    key === 'ECPAY_OPERATION_MODE'
      ? mode
      : 'https://api.example.com/api/ecpay/return';

  return { get, getOrThrow: get } as unknown as ConfigService;
};
const production = configOf('Production');
const base = new EcpayBaseService(production);

const respond = (data: unknown) => post.mockReturnValueOnce(of({ data }));
const failWith = (status?: number) =>
  post.mockReturnValueOnce(
    throwError(
      () =>
        new AxiosError(
          'request failed',
          undefined,
          undefined,
          undefined,
          status ? ({ status } as AxiosResponse) : undefined,
        ),
    ),
  );

const sent = () => {
  const [url, body] = post.mock.calls[0];
  const fields = Object.fromEntries(new URLSearchParams(body));

  expect(base.isCheckMacValueValid(fields, BRAND_CREDENTIALS)).toBe(true);
  delete fields.CheckMacValue;

  return { fields, url };
};

beforeEach(() => {
  post.mockReset();
});

// https://developers.ecpay.com.tw/2885/
describe('EcpayDoActionService.execute', () => {
  const execute = (config = production) =>
    new EcpayDoActionService(config, http, base).execute(
      'R',
      { amount: 120, merchantTradeNo: 'PAY1', tradeNo: '2601010000001' },
      BRAND_CREDENTIALS,
    );

  it('帶檢查碼送出退款並回傳結果', async () => {
    respond('MerchantID=3002607&RtnCode=1&RtnMsg=OK&TradeNo=2601010000001');

    await expect(execute()).resolves.toMatchObject({ RtnCode: '1' });
    expect(sent()).toEqual({
      fields: {
        Action: 'R',
        MerchantID: BRAND_CREDENTIALS.merchantId,
        MerchantTradeNo: 'PAY1',
        TotalAmount: '120',
        TradeNo: '2601010000001',
      },
      url: 'https://payment.ecpay.com.tw/CreditDetail/DoAction',
    });
  });

  it('測試模式不送出，因為綠界沒有對應的測試環境', async () => {
    await expect(execute(configOf('Test'))).rejects.toMatchObject({
      status: 503,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('綠界明確拒絕時丟出原因，不當成結果不明', async () => {
    respond(
      `RtnCode=0&RtnMsg=${encodeURIComponent('error_overflow 餘額不足')}`,
    );

    const error: unknown = await execute().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ message: 'error_overflow 餘額不足' });
    expect(error).not.toBeInstanceOf(EcpayResultUnknownError);
  });

  it.each([
    ['斷線', () => failWith()],
    ['綠界 5xx', () => failWith(502)],
    ['回應不是預期格式', () => respond('<html>error</html>')],
  ])('%s時是結果不明，可能已經退款，不能當成失敗重退', async (_, arrange) => {
    arrange();

    await expect(execute()).rejects.toBeInstanceOf(EcpayResultUnknownError);
  });

  it('綠界 4xx 代表沒有受理，不是結果不明', async () => {
    failWith(403);

    await expect(execute()).rejects.not.toBeInstanceOf(EcpayResultUnknownError);
  });
});

// https://developers.ecpay.com.tw/2890/
describe('EcpayQueryTradeInfoService.queryTradeInfo', () => {
  const query = (config = production) =>
    new EcpayQueryTradeInfoService(config, http, base).queryTradeInfo(
      'PAY1',
      BRAND_CREDENTIALS,
    );
  const trade = {
    MerchantID: BRAND_CREDENTIALS.merchantId,
    MerchantTradeNo: 'PAY1',
    TradeAmt: '120',
    TradeStatus: '1',
  };
  const signed = {
    ...trade,
    CheckMacValue: base.generateCheckMacValue(trade, BRAND_CREDENTIALS),
  };

  it.each([
    ['Test', 'https://payment-stage.ecpay.com.tw'],
    ['Production', 'https://payment.ecpay.com.tw'],
  ] as const)('%s 模式查到對應的網址並驗證回應', async (mode, origin) => {
    respond(new URLSearchParams(signed).toString());

    await expect(query(configOf(mode))).resolves.toEqual(signed);
    expect(sent()).toMatchObject({
      fields: {
        MerchantID: BRAND_CREDENTIALS.merchantId,
        MerchantTradeNo: 'PAY1',
      },
      url: `${origin}/Cashier/QueryTradeInfo/V5`,
    });
  });

  it('回應被改過金額時不採用', async () => {
    respond(new URLSearchParams({ ...signed, TradeAmt: '1' }).toString());

    await expect(query()).rejects.toThrow('Invalid CheckMacValue');
  });

  it('回應沒有交易狀態時丟錯', async () => {
    respond('0|error');

    await expect(query()).rejects.toThrow('Unexpected');
  });

  it('403 是查詢太頻繁，其他錯誤原樣丟出', async () => {
    failWith(403);
    await expect(query()).rejects.toBeInstanceOf(EcpayRateLimitedError);

    failWith(500);
    await expect(query()).rejects.toBeInstanceOf(AxiosError);
  });
});

// https://developers.ecpay.com.tw/2894/
describe('EcpayQueryCreditDetailService', () => {
  const serviceOf = (config = production) =>
    new EcpayQueryCreditDetailService(config, http, base);
  const query = () =>
    serviceOf().queryCreditDetail(
      { amount: 120, authorizationNo: '777777' },
      BRAND_CREDENTIALS,
    );

  it('只有正式環境且設定了商家檢查碼才能查', () => {
    expect(serviceOf().isAvailable(BRAND_CREDENTIALS)).toBe(true);
    expect(
      serviceOf().isAvailable({
        ...BRAND_CREDENTIALS,
        creditCheckCode: undefined,
      } as never),
    ).toBe(false);
    expect(serviceOf(configOf('Test')).isAvailable(BRAND_CREDENTIALS)).toBe(
      false,
    );
  });

  it.each([
    ['字串', (value: object) => JSON.stringify(value)],
    ['物件', (value: object) => value],
  ])('回應是 JSON %s時都能解析', async (_, encode) => {
    const detail = { RtnMsg: '', RtnValue: { status: '已關帳' } };
    respond(encode(detail));

    await expect(query()).resolves.toEqual(detail);
    expect(sent()).toEqual({
      fields: {
        CreditAmount: '120',
        CreditCheckCode: BRAND_CREDENTIALS.creditCheckCode,
        CreditRefundId: '777777',
        MerchantID: BRAND_CREDENTIALS.merchantId,
      },
      url: 'https://payment.ecpay.com.tw/CreditDetail/QueryTrade/V2',
    });
  });

  it('403 是查詢太頻繁，格式不對時丟錯', async () => {
    failWith(403);
    await expect(query()).rejects.toBeInstanceOf(EcpayRateLimitedError);

    respond('{}');
    await expect(query()).rejects.toThrow('Unexpected');
  });
});
