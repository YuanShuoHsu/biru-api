import {
  BRAND_CREDENTIALS,
  STORE_CREDENTIALS,
} from '../../test/ecpay-merchants.js';
import { badRequestError } from '../orders/order-errors.js';

import { EcpayController } from './ecpay.controller.js';
import { EcpayEmbeddedService } from './services/ecpay-embedded.service.js';
import { EcpayRejectedError, encryptData } from './utils/ecpay.js';

import type { HttpService } from '@nestjs/axios';
import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

const config: Record<string, string> = {
  ECPAY_BASE_RETURN_URL: 'https://api.example.com/api/ecpay/return',
  ECPAY_OPERATION_MODE: 'Test',
  NEXT_ADMIN_URL: 'https://admin.example.com',
  NEXT_URL: 'https://shop.example.com',
};
const configService = {
  getOrThrow: (key: string) => config[key],
} as unknown as ConfigService;

const embeddedService = new EcpayEmbeddedService(
  configService,
  {} as HttpService,
);
const callbackLog = {
  markFailed: vi.fn(),
  markHandled: vi.fn(),
  record: vi.fn(),
};
const ordersService = {
  releaseEmbeddedPaymentRequest: vi.fn(),
  startEmbeddedPayment: vi.fn(),
  canReadOrderById: vi.fn(),
  createPaymentAttempt: vi.fn(),
  findAttemptOrderId: vi.fn(),
  findPaymentReturnUrl: vi.fn(),
  isEmbeddedPaymentAttempt: vi.fn(),
  recordPaymentResult: vi.fn(),
};

const previousPayment = {
  recoverPreviousPayment: vi.fn(),
};

const paymentMerchants = {
  find: vi.fn(),
  forNotification: vi.fn(),
  forOrder: vi.fn(),
  forTrade: vi.fn(),
};

const controller = new EcpayController(
  {} as never,
  callbackLog as never,
  {} as never,
  embeddedService,
  previousPayment as never,
  {} as never,
  ordersService as never,
  paymentMerchants as never,
  {} as never,
  {} as never,
  configService,
);

const MERCHANT_TRADE_NO = 'PAY20250101ABCD1234';

const notice = {
  RtnCode: 1,
  RtnMsg: '交易成功',
  MerchantID: '3002607',
  OrderInfo: {
    MerchantTradeNo: MERCHANT_TRADE_NO,
    TradeNo: '2501011200001234',
    TradeAmt: 110,
    PaymentDate: '2025/01/01 12:01:02',
    ChargeFee: 3.3,
    ProcessFee: 1,
  },
};

const notification = (data: unknown = notice, overrides = {}) => ({
  MerchantID: '3002607',
  RpHeader: { Timestamp: 1735704000 },
  TransCode: 1,
  TransMsg: 'Success',
  Data: encryptData(
    encodeURIComponent(JSON.stringify(data)),
    BRAND_CREDENTIALS.hashKey,
    BRAND_CREDENTIALS.hashIv,
  ),
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  callbackLog.record.mockResolvedValue('log');
  ordersService.isEmbeddedPaymentAttempt.mockResolvedValue(true);
  previousPayment.recoverPreviousPayment.mockResolvedValue(false);
  paymentMerchants.find.mockResolvedValue(BRAND_CREDENTIALS);
  paymentMerchants.forNotification.mockResolvedValue(BRAND_CREDENTIALS);
  paymentMerchants.forOrder.mockResolvedValue({
    credentials: STORE_CREDENTIALS,
    storeMerchantId: STORE_CREDENTIALS.merchantId,
  });
  paymentMerchants.forTrade.mockResolvedValue(STORE_CREDENTIALS);
});

describe('EcpayController 站內付取得 Token', () => {
  const dto = { orderId: 'o1', TradeDesc: '碧露訂單' };

  it('不能讀這張訂單時不建立付款嘗試', async () => {
    ordersService.canReadOrderById.mockResolvedValue(false);
    const getToken = vi.spyOn(embeddedService, 'getTokenbyTrade');

    await expect(
      controller.createEmbeddedToken(dto, null),
    ).rejects.toMatchObject({ status: 403 });
    expect(ordersService.createPaymentAttempt).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it('不在白名單的 returnUrl 直接拒絕', async () => {
    await expect(
      controller.createEmbeddedToken(
        { ...dto, returnUrl: 'https://evil.example.org/back' },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'returnUrlNotAllowed' },
    });
    expect(ordersService.createPaymentAttempt).not.toHaveBeenCalled();
  });

  it('綠界拒絕發 Token 時回已翻譯的錯誤', async () => {
    ordersService.canReadOrderById.mockResolvedValue(true);
    ordersService.createPaymentAttempt.mockResolvedValue({
      merchantTradeNo: MERCHANT_TRADE_NO,
    });
    vi.spyOn(embeddedService, 'getTokenbyTrade').mockRejectedValue(
      new EcpayRejectedError('特店未開通'),
    );

    await expect(
      controller.createEmbeddedToken(dto, null),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'paymentRejected' },
    });
  });

  it('門市不能線上付款時不建立付款嘗試', async () => {
    ordersService.canReadOrderById.mockResolvedValue(true);
    paymentMerchants.forOrder.mockRejectedValue(
      badRequestError('onlinePaymentUnavailableForStore'),
    );

    await expect(
      controller.createEmbeddedToken(dto, null),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'onlinePaymentUnavailableForStore' },
    });
    expect(ordersService.createPaymentAttempt).not.toHaveBeenCalled();
  });

  it('付款嘗試建立失敗時不向綠界取 Token', async () => {
    ordersService.canReadOrderById.mockResolvedValue(true);
    ordersService.createPaymentAttempt.mockRejectedValue(
      new Error('embeddedPaymentUnavailable'),
    );
    const getToken = vi.spyOn(embeddedService, 'getTokenbyTrade');

    await expect(controller.createEmbeddedToken(dto, null)).rejects.toThrow(
      'embeddedPaymentUnavailable',
    );
    expect(getToken).not.toHaveBeenCalled();
  });

  it('前一筆付款查到已付款時不再建立付款嘗試', async () => {
    ordersService.canReadOrderById.mockResolvedValue(true);
    previousPayment.recoverPreviousPayment.mockResolvedValue(true);

    await expect(
      controller.createEmbeddedToken(dto, null),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'orderAlreadyPaid' },
    });
    expect(previousPayment.recoverPreviousPayment).toHaveBeenCalledWith('o1');
    expect(ordersService.createPaymentAttempt).not.toHaveBeenCalled();
  });

  it('以站內付建立付款嘗試並回傳 Token', async () => {
    const order = { merchantTradeNo: MERCHANT_TRADE_NO };
    ordersService.canReadOrderById.mockResolvedValue(true);
    ordersService.createPaymentAttempt.mockResolvedValue(order);
    vi.spyOn(embeddedService, 'getTokenbyTrade').mockResolvedValue({
      RtnCode: 1,
      RtnMsg: '成功',
      Token: 'token',
      TokenExpireDate: '2025/01/01 12:30:00',
    });

    await expect(
      controller.createEmbeddedToken(
        {
          ...dto,
          accessToken: 'access',
          returnUrl: 'https://shop.example.com/o',
        },
        null,
      ),
    ).resolves.toEqual({
      expiresAt: new Date('2025-01-01T04:30:00Z'),
      merchantTradeNo: MERCHANT_TRADE_NO,
      serverType: 'Stage',
      token: 'token',
    });
    expect(ordersService.canReadOrderById).toHaveBeenCalledWith(
      'o1',
      null,
      'access',
    );
    expect(ordersService.createPaymentAttempt).toHaveBeenCalledWith(
      'o1',
      'embedded',
      'https://shop.example.com/o',
      STORE_CREDENTIALS.merchantId,
    );
    expect(embeddedService.getTokenbyTrade).toHaveBeenCalledWith(
      order,
      '碧露訂單',
      STORE_CREDENTIALS,
    );
  });
});

describe('EcpayController 站內付建立交易', () => {
  const dto = { merchantTradeNo: MERCHANT_TRADE_NO, payToken: 'pay' };

  it('付款嘗試不可付款時不送出交易', async () => {
    ordersService.startEmbeddedPayment.mockRejectedValue(
      new Error('notAwaitingPayment'),
    );
    const createPayment = vi.spyOn(embeddedService, 'createPayment');

    await expect(controller.createEmbeddedPayment(dto, null)).rejects.toThrow(
      'notAwaitingPayment',
    );
    expect(createPayment).not.toHaveBeenCalled();
  });

  it.each([
    [
      { ThreeDInfo: { ThreeDURL: 'https://3d.example.com' } },
      { threeDUrl: 'https://3d.example.com', twqr: null, unionPayUrl: null },
    ],
    [
      { TWQRlInfo: { QRcode: 'qr', RedirectURL: 'https://twqr.example.com' } },
      {
        threeDUrl: null,
        twqr: { qrCode: 'qr', redirectUrl: 'https://twqr.example.com' },
        unionPayUrl: null,
      },
    ],
    [
      { UnionPayInfo: { UnionPayURL: 'https://union.example.com' } },
      { threeDUrl: null, twqr: null, unionPayUrl: 'https://union.example.com' },
    ],
    [
      { ThreeDInfo: { ThreeDURL: '' } },
      { threeDUrl: null, twqr: null, unionPayUrl: null },
    ],
  ])('依付款方式回傳導向資訊 %#', async (result, expected) => {
    vi.spyOn(embeddedService, 'createPayment').mockResolvedValue({
      RtnCode: 1,
      RtnMsg: '成功',
      OrderInfo: { MerchantTradeNo: MERCHANT_TRADE_NO },
      ...result,
    });

    await expect(
      controller.createEmbeddedPayment({ ...dto, accessToken: 'access' }, null),
    ).resolves.toEqual(expected);
    expect(ordersService.startEmbeddedPayment).toHaveBeenCalledWith(
      MERCHANT_TRADE_NO,
      null,
      'access',
    );
    expect(embeddedService.createPayment).toHaveBeenCalledWith(
      'pay',
      MERCHANT_TRADE_NO,
      STORE_CREDENTIALS,
    );
    expect(
      ordersService.startEmbeddedPayment.mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(embeddedService.createPayment).mock.invocationCallOrder[0],
    );
  });

  it('綠界拒絕時回已翻譯的錯誤，並清掉這次寫入的送出時間', async () => {
    const requestedAt = new Date('2025-01-01T04:00:00Z');
    ordersService.startEmbeddedPayment.mockResolvedValue(requestedAt);
    vi.spyOn(embeddedService, 'createPayment').mockRejectedValue(
      new EcpayRejectedError('拒絕交易'),
    );

    await expect(
      controller.createEmbeddedPayment(dto, null),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'paymentRejected' },
    });
    expect(ordersService.releaseEmbeddedPaymentRequest).toHaveBeenCalledWith(
      MERCHANT_TRADE_NO,
      requestedAt,
    );
  });

  it('已送出過的付款嘗試再送一次時被拒，不呼叫綠界也不清送出時間', async () => {
    ordersService.startEmbeddedPayment.mockRejectedValue(
      new ConflictException({ code: 'embeddedPaymentAlreadyRequested' }),
    );
    const createPayment = vi.spyOn(embeddedService, 'createPayment');

    await expect(
      controller.createEmbeddedPayment(dto, null),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'embeddedPaymentAlreadyRequested' },
    });
    expect(createPayment).not.toHaveBeenCalled();
    expect(ordersService.releaseEmbeddedPaymentRequest).not.toHaveBeenCalled();
  });

  it('被綠界拒絕清回後，可以用新的 PayToken 重新送出', async () => {
    const first = new Date('2025-01-01T04:00:00Z');
    const second = new Date('2025-01-01T04:01:00Z');
    ordersService.startEmbeddedPayment
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const createPayment = vi
      .spyOn(embeddedService, 'createPayment')
      .mockRejectedValueOnce(new EcpayRejectedError('拒絕交易'))
      .mockResolvedValueOnce({
        RtnCode: 1,
        RtnMsg: '成功',
        OrderInfo: { MerchantTradeNo: MERCHANT_TRADE_NO },
        ThreeDInfo: { ThreeDURL: 'https://3d.example.com' },
      });

    await expect(
      controller.createEmbeddedPayment(dto, null),
    ).rejects.toMatchObject({ response: { code: 'paymentRejected' } });
    await expect(
      controller.createEmbeddedPayment({ ...dto, payToken: 'pay-2' }, null),
    ).resolves.toMatchObject({ threeDUrl: 'https://3d.example.com' });

    expect(ordersService.releaseEmbeddedPaymentRequest).toHaveBeenCalledTimes(
      1,
    );
    expect(ordersService.releaseEmbeddedPaymentRequest).toHaveBeenCalledWith(
      MERCHANT_TRADE_NO,
      first,
    );
    expect(createPayment).toHaveBeenLastCalledWith(
      'pay-2',
      MERCHANT_TRADE_NO,
      STORE_CREDENTIALS,
    );
  });

  it('逾時等不是綠界明確拒絕的錯誤不清送出時間', async () => {
    ordersService.startEmbeddedPayment.mockResolvedValue(new Date());
    vi.spyOn(embeddedService, 'createPayment').mockRejectedValue(
      new Error('timeout of 30000ms exceeded'),
    );

    await expect(controller.createEmbeddedPayment(dto, null)).rejects.toThrow(
      'timeout of 30000ms exceeded',
    );
    expect(ordersService.releaseEmbeddedPaymentRequest).not.toHaveBeenCalled();
  });
});

describe('EcpayController 站內付付款結果', () => {
  const recorded = {
    MerchantTradeNo: MERCHANT_TRADE_NO,
    PaymentDate: '2025/01/01 12:01:02',
    PaymentTypeChargeFee: '3.3',
    RtnCode: '1',
    RtnMsg: '交易成功',
    TradeAmt: '110',
    TradeNo: '2501011200001234',
  };

  it('ReturnURL 解密後進同一套付款結果處理，重複通知也回 1|OK', async () => {
    ordersService.recordPaymentResult.mockResolvedValue('handled');

    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '1|OK',
    );
    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '1|OK',
    );

    expect(ordersService.recordPaymentResult).toHaveBeenCalledWith(recorded);
    expect(callbackLog.record).toHaveBeenCalledWith({
      endpoint: 'return',
      macValid: true,
      merchantTradeNo: MERCHANT_TRADE_NO,
      rawBody: recorded,
    });
    expect(callbackLog.markHandled).toHaveBeenCalledWith('log');
  });

  it('款項已收但訂單不能認列時已記下待退回，回 1|OK 不讓綠界重送', async () => {
    ordersService.recordPaymentResult.mockResolvedValue('refundPending');

    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '1|OK',
    );
    expect(callbackLog.markHandled).toHaveBeenCalledWith('log');
    expect(callbackLog.markFailed).not.toHaveBeenCalled();
  });

  it('還有其他付款沒有結果時回 1|OK，並立刻查證那些付款', async () => {
    ordersService.recordPaymentResult.mockResolvedValue('held');
    ordersService.findAttemptOrderId.mockResolvedValue('order');

    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '1|OK',
    );
    expect(callbackLog.markHandled).toHaveBeenCalledWith('log');
    await vi.waitFor(() =>
      expect(previousPayment.recoverPreviousPayment).toHaveBeenCalledWith(
        'order',
      ),
    );
  });

  it('對不上訂單時回 0|FAIL 讓綠界重送', async () => {
    ordersService.recordPaymentResult.mockResolvedValue('unmatched');

    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '0|FAIL',
    );
    expect(callbackLog.markFailed).toHaveBeenCalled();
  });

  it.each([
    [
      '特店編號不符',
      notification(notice, { MerchantID: '2000132' }),
      '2000132',
    ],
    ['解密失敗', notification(notice, { Data: 'not-encrypted' }), '3002607'],
  ])(
    '%s時記為驗證失敗、只存外層欄位、不處理訂單',
    async (_, body, merchantId) => {
      await expect(controller.embeddedReturn(body)).resolves.toBe('0|FAIL');

      expect(ordersService.recordPaymentResult).not.toHaveBeenCalled();
      expect(callbackLog.record).toHaveBeenCalledWith({
        endpoint: 'return',
        macValid: false,
        merchantTradeNo: undefined,
        rawBody: {
          MerchantID: merchantId,
          RpHeader: '{"Timestamp":1735704000}',
          TransCode: '1',
          TransMsg: 'Success',
        },
      });
    },
  );

  it('查付款嘗試出錯時記下錯誤，回 0|FAIL、result 導回前台首頁', async () => {
    ordersService.isEmbeddedPaymentAttempt.mockRejectedValue(
      new Error('connection lost'),
    );

    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '0|FAIL',
    );
    await expect(
      controller.embeddedResult({ ResultData: JSON.stringify(notification()) }),
    ).resolves.toEqual({ statusCode: 303, url: 'https://shop.example.com' });

    expect(ordersService.recordPaymentResult).not.toHaveBeenCalled();
    expect(callbackLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'return', error: 'connection lost' }),
    );
    expect(callbackLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'result', error: 'connection lost' }),
    );
  });

  it('交易編號不是站內付付款嘗試時視為驗證失敗', async () => {
    ordersService.isEmbeddedPaymentAttempt.mockResolvedValue(false);

    await expect(controller.embeddedReturn(notification())).resolves.toBe(
      '0|FAIL',
    );
    expect(ordersService.isEmbeddedPaymentAttempt).toHaveBeenCalledWith(
      MERCHANT_TRADE_NO,
    );
    expect(ordersService.recordPaymentResult).not.toHaveBeenCalled();
    expect(callbackLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        macValid: false,
        merchantTradeNo: MERCHANT_TRADE_NO,
      }),
    );
  });

  it('OrderResultURL 解析 ResultData 後處理，並導回付款前的頁面', async () => {
    ordersService.recordPaymentResult.mockResolvedValue('handled');
    ordersService.findPaymentReturnUrl.mockResolvedValue(
      'https://shop.example.com/orders/o1',
    );

    await expect(
      controller.embeddedResult({
        ResultData: JSON.stringify(notification()),
      }),
    ).resolves.toEqual({
      statusCode: 303,
      url: 'https://shop.example.com/orders/o1',
    });
    expect(ordersService.recordPaymentResult).toHaveBeenCalledWith(recorded);
    expect(ordersService.findPaymentReturnUrl).toHaveBeenCalledWith(
      MERCHANT_TRADE_NO,
    );
  });

  it('ResultData 無法解析時導回前台首頁', async () => {
    await expect(
      controller.embeddedResult({ ResultData: '{' }),
    ).resolves.toEqual({ statusCode: 303, url: 'https://shop.example.com' });
    expect(ordersService.recordPaymentResult).not.toHaveBeenCalled();
    expect(callbackLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'result', macValid: false }),
    );
  });
});
