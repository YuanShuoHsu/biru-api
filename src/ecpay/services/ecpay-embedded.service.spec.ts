import { of } from 'rxjs';

import { BRAND_CREDENTIALS } from '../../../test/ecpay-merchants.js';

import { EcpayEmbeddedService } from './ecpay-embedded.service.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';

const config: Record<string, string> = {
  ECPAY_BASE_RETURN_URL: 'https://api.example.com/api/ecpay/return',
  ECPAY_OPERATION_MODE: 'Test',
};

const encrypt = (value: unknown) =>
  encryptData(
    encodeURIComponent(JSON.stringify(value)),
    BRAND_CREDENTIALS.hashKey,
    BRAND_CREDENTIALS.hashIv,
  );

const decrypt = (value: string) =>
  JSON.parse(
    decodeUrlEncoded(
      decryptData(value, BRAND_CREDENTIALS.hashKey, BRAND_CREDENTIALS.hashIv),
    ),
  );

const post = vi.fn();
const service = new EcpayEmbeddedService(
  { getOrThrow: (key: string) => config[key] } as unknown as ConfigService,
  { post } as unknown as HttpService,
);

const respond = (data: unknown, transCode = 1, transMsg = '') =>
  post.mockReturnValueOnce(
    of({
      data: { Data: encrypt(data), TransCode: transCode, TransMsg: transMsg },
    }),
  );

const order = (
  paymentMethod: string,
  customer: Record<string, string> = {
    email: 'amy@example.com',
    name: 'Amy',
    telephone: '+886912345678',
  },
) =>
  ({
    confirmationNumber: 'ORD20250101ABCD1234',
    customer,
    discount: '10',
    items: [{ menuItemName: '拿鐵', orderQuantity: 2, unitPrice: '60' }],
    merchantTradeNo: 'PAY20250101ABCD1234',
    paymentMethod,
  }) as never;

const sentRequest = () => {
  const [url, body, options] = post.mock.calls[0];

  return { url, body, options, data: decrypt(body.Data) };
};

beforeEach(() => {
  post.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-01T04:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('EcpayEmbeddedService.getTokenbyTrade', () => {
  const token = {
    RtnCode: 1,
    RtnMsg: '成功',
    MerchantID: '3002607',
    Token: 'abc',
    TokenExpireDate: '2025/01/01 12:30:00',
  };

  it('組出只帶該付款方式的 Token 請求', async () => {
    respond(token);

    await expect(
      service.getTokenbyTrade(order('Credit'), '碧露訂單', BRAND_CREDENTIALS),
    ).resolves.toEqual(token);

    const { url, body, options, data } = sentRequest();
    expect(url).toBe(
      'https://ecpg-stage.ecpay.com.tw/Merchant/GetTokenbyTrade',
    );
    expect(options).toMatchObject({ timeout: 30_000 });
    expect(body).toMatchObject({
      MerchantID: '3002607',
      RqHeader: { Timestamp: 1735704000 },
    });
    expect(data).toEqual({
      MerchantID: '3002607',
      RememberCard: 0,
      PaymentUIType: 2,
      ChoosePaymentList: '1',
      OrderInfo: {
        MerchantTradeDate: '2025/01/01 12:00:00',
        MerchantTradeNo: 'PAY20250101ABCD1234',
        ReturnURL: 'https://api.example.com/api/ecpay/embedded/return',
        ItemName: '拿鐵 x2',
        TotalAmount: 110,
        TradeDesc: '碧露訂單',
      },
      CardInfo: {
        OrderResultURL: 'https://api.example.com/api/ecpay/embedded/result',
      },
      ConsumerInfo: { Email: 'amy@example.com', Phone: '0912345678' },
      CustomField: 'ORD20250101ABCD1234',
    });
  });

  it.each([
    [{ name: 'Amy', telephone: '+81312345678' }, { Phone: '81312345678' }],
    [
      {
        email: 'amy@example.photography',
        name: 'Amy',
        telephone: '0912345678',
      },
      { Phone: '0912345678' },
    ],
    [
      { email: 'amy@example.com', name: 'Amy', telephone: '123' },
      { Email: 'amy@example.com' },
    ],
    [
      { email: 'amy@example.com', name: 'Amy', telephone: '+886223456789' },
      { Email: 'amy@example.com' },
    ],
    [
      { email: 'amy@example.com', name: 'Amy', telephone: '0912345678#12' },
      { Email: 'amy@example.com' },
    ],
    [{ name: 'Amy', telephone: '0800123456' }, { Phone: '0800123456' }],
  ])(
    'ConsumerInfo 只帶符合綠界格式的 Email 與 Phone',
    async (customer, info) => {
      respond(token);

      await service.getTokenbyTrade(
        order('Credit', customer),
        '碧露訂單',
        BRAND_CREDENTIALS,
      );

      expect(sentRequest().data.ConsumerInfo).toEqual(info);
    },
  );

  it('沒有可用的 Email 或 Phone 時不送出', async () => {
    await expect(
      service.getTokenbyTrade(
        order('Credit', { name: 'Amy' }),
        '碧露訂單',
        BRAND_CREDENTIALS,
      ),
    ).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['ApplePay', '7', undefined],
    [
      'TWQR',
      '11',
      { OrderResultURL: 'https://api.example.com/api/ecpay/embedded/result' },
    ],
  ])('%s 帶 ChoosePaymentList %s', async (method, list, ePaymentInfo) => {
    respond(token);

    await service.getTokenbyTrade(order(method), '碧露訂單', BRAND_CREDENTIALS);

    const { data } = sentRequest();
    expect(data.ChoosePaymentList).toBe(list);
    expect(data.CardInfo).toBeUndefined();
    expect(data.EPaymentInfo).toEqual(ePaymentInfo);
  });

  it.each(['Cash', 'Jkopay', 'iPASS', 'WeiXin'])(
    '%s 不走站內付',
    async (method) => {
      await expect(
        service.getTokenbyTrade(order(method), '碧露訂單', BRAND_CREDENTIALS),
      ).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
    },
  );

  it('TransCode 非 1 時拋出 TransMsg', async () => {
    respond({}, 999, 'Fail');

    await expect(
      service.getTokenbyTrade(order('Credit'), '碧露訂單', BRAND_CREDENTIALS),
    ).rejects.toMatchObject({ name: 'EcpayRejectedError', message: 'Fail' });
  });

  it('RtnCode 非 1 時拋出 RtnMsg', async () => {
    respond({ RtnCode: 10100050, RtnMsg: '參數錯誤' });

    await expect(
      service.getTokenbyTrade(order('Credit'), '碧露訂單', BRAND_CREDENTIALS),
    ).rejects.toMatchObject({
      name: 'EcpayRejectedError',
      message: '參數錯誤',
    });
  });
});

describe('EcpayEmbeddedService.createPayment', () => {
  it('以 PayToken 與同一個 MerchantTradeNo 建立交易並回傳 ThreeDURL', async () => {
    respond({
      RtnCode: 1,
      RtnMsg: '成功',
      OrderInfo: { MerchantTradeNo: 'PAY20250101ABCD1234' },
      ThreeDInfo: { ThreeDURL: 'https://ecpg-stage.ecpay.com.tw/3d' },
    });

    const result = await service.createPayment(
      'pay-token',
      'PAY20250101ABCD1234',
      BRAND_CREDENTIALS,
    );

    expect(result.ThreeDInfo?.ThreeDURL).toBe(
      'https://ecpg-stage.ecpay.com.tw/3d',
    );
    const { url, data } = sentRequest();
    expect(url).toBe('https://ecpg-stage.ecpay.com.tw/Merchant/CreatePayment');
    expect(data).toEqual({
      MerchantID: '3002607',
      PayToken: 'pay-token',
      MerchantTradeNo: 'PAY20250101ABCD1234',
    });
  });

  it('TWQR 回傳 TWQRlInfo', async () => {
    const twqr = {
      QRcode: 'TWQRP://...',
      RedirectURL: 'https://ecpg-stage.ecpay.com.tw/twqr',
    };
    respond({
      RtnCode: 1,
      RtnMsg: '成功',
      OrderInfo: { MerchantTradeNo: 'PAY20250101ABCD1234' },
      TWQRlInfo: twqr,
    });

    const result = await service.createPayment(
      'pay-token',
      'PAY20250101ABCD1234',
      BRAND_CREDENTIALS,
    );

    expect(result.TWQRlInfo).toEqual(twqr);
    expect(result.ThreeDInfo).toBeUndefined();
  });

  it('TransCode 非 1 時拋出 TransMsg', async () => {
    respond({}, 999, 'Fail');

    await expect(
      service.createPayment(
        'pay-token',
        'PAY20250101ABCD1234',
        BRAND_CREDENTIALS,
      ),
    ).rejects.toMatchObject({ name: 'EcpayRejectedError', message: 'Fail' });
  });

  it('正式環境打 ecpg.ecpay.com.tw', async () => {
    const production = new EcpayEmbeddedService(
      {
        getOrThrow: (key: string) =>
          key === 'ECPAY_OPERATION_MODE' ? 'Production' : config[key],
      } as unknown as ConfigService,
      { post } as unknown as HttpService,
    );
    respond({ RtnCode: 1, RtnMsg: '成功', OrderInfo: {} });

    await production.createPayment(
      'pay-token',
      'PAY20250101ABCD1234',
      BRAND_CREDENTIALS,
    );

    expect(sentRequest().url).toBe(
      'https://ecpg.ecpay.com.tw/Merchant/CreatePayment',
    );
  });

  it('RtnCode 非 1 時拋出 RtnMsg', async () => {
    respond({ RtnCode: 0, RtnMsg: 'Token 已過期' });

    await expect(
      service.createPayment(
        'pay-token',
        'PAY20250101ABCD1234',
        BRAND_CREDENTIALS,
      ),
    ).rejects.toMatchObject({ message: 'Token 已過期' });
  });
});

describe('EcpayEmbeddedService.toPaymentResult', () => {
  const notice = {
    RtnCode: 1,
    RtnMsg: '交易成功',
    MerchantID: '3002607',
    OrderInfo: {
      MerchantTradeNo: 'PAY20250101ABCD1234',
      TradeNo: '2501011200001234',
      TradeAmt: 110,
      TradeDate: '2025/01/01 12:00:00',
      PaymentType: 'Credit',
      PaymentDate: '2025/01/01 12:01:02',
      ChargeFee: 3.3,
      ProcessFee: 1,
      TradeStatus: '1',
    },
    CardInfo: { Gwsr: 12345, AuthCode: '777777', Card4No: '2222' },
    CustomField: 'ORD20250101ABCD1234',
  };

  const notification = (data: unknown, overrides = {}) => ({
    MerchantID: '3002607',
    RpHeader: { Timestamp: 1735704000 },
    TransCode: 1,
    TransMsg: 'Success',
    Data: encrypt(data),
    ...overrides,
  });

  it('解密後轉成全方位金流付款通知的欄位，手續費只取 ChargeFee', () => {
    expect(
      service.toPaymentResult(notification(notice), BRAND_CREDENTIALS),
    ).toEqual({
      CustomField: 'ORD20250101ABCD1234',
      MerchantTradeNo: 'PAY20250101ABCD1234',
      PaymentDate: '2025/01/01 12:01:02',
      PaymentType: 'Credit',
      PaymentTypeChargeFee: '3.3',
      RtnCode: '1',
      RtnMsg: '交易成功',
      TradeAmt: '110',
      TradeDate: '2025/01/01 12:00:00',
      TradeNo: '2501011200001234',
      card4no: '2222',
      gwsr: '12345',
    });
  });

  it('付款失敗、模擬付款與沒有卡片資訊的通知照樣轉出', () => {
    expect(
      service.toPaymentResult(
        notification({
          RtnCode: 10100248,
          RtnMsg: '拒絕交易',
          MerchantID: '3002607',
          SimulatePaid: 1,
          OrderInfo: {
            MerchantTradeNo: 'PAY20250101ABCD1234',
            TradeAmt: 110,
          },
        }),
        BRAND_CREDENTIALS,
      ),
    ).toEqual({
      MerchantTradeNo: 'PAY20250101ABCD1234',
      RtnCode: '10100248',
      RtnMsg: '拒絕交易',
      SimulatePaid: '1',
      TradeAmt: '110',
    });
  });

  it.each([
    ['外層特店編號不符', notification(notice, { MerchantID: '2000132' })],
    [
      '解密後的特店編號不符',
      notification({ ...notice, MerchantID: '2000132' }),
    ],
    ['TransCode 不是 1', notification(notice, { TransCode: 0 })],
    [
      '以其他金鑰加密',
      notification(notice, {
        Data: encryptData(
          encodeURIComponent(JSON.stringify(notice)),
          'aaaaaaaaaaaaaaaa',
          'bbbbbbbbbbbbbbbb',
        ),
      }),
    ],
    ['Data 不是密文', notification(notice, { Data: 'not-encrypted' })],
    ['沒有 Data', notification(notice, { Data: undefined })],
    ['沒有特店交易編號', notification({ ...notice, OrderInfo: {} })],
    ['不是物件', undefined],
  ])('%s時視為驗證失敗', (_, body) => {
    expect(service.toPaymentResult(body, BRAND_CREDENTIALS)).toBeNull();
  });
});

describe('EcpayEmbeddedService.queryTrade', () => {
  it('向站內付查詢訂單 API 查詢，轉成對帳用的欄位，手續費只取 ChargeFee', async () => {
    respond({
      RtnCode: 1,
      RtnMsg: '成功',
      MerchantID: '3002607',
      OrderInfo: {
        MerchantTradeNo: 'PAY20250101ABCD1234',
        TradeNo: '2501011200001234',
        TradeAmt: 110,
        TradeDate: '2025/01/01 12:00:00',
        PaymentType: 'Credit',
        PaymentDate: '2025/01/01 12:01:02',
        ChargeFee: 3.3,
        ProcessFee: 1,
        TradeStatus: '1',
      },
      CardInfo: { Gwsr: 12345, Card4No: '2222' },
    });

    await expect(
      service.queryTrade('PAY20250101ABCD1234', BRAND_CREDENTIALS),
    ).resolves.toEqual({
      MerchantTradeNo: 'PAY20250101ABCD1234',
      PaymentDate: '2025/01/01 12:01:02',
      PaymentType: 'Credit',
      PaymentTypeChargeFee: '3.3',
      TradeAmt: '110',
      TradeDate: '2025/01/01 12:00:00',
      TradeNo: '2501011200001234',
      TradeStatus: '1',
      card4no: '2222',
      gwsr: '12345',
    });

    const { url, data } = sentRequest();
    expect(url).toBe(
      'https://ecpayment-stage.ecpay.com.tw/1.0.0/Cashier/QueryTrade',
    );
    expect(data).toEqual({
      MerchantID: '3002607',
      MerchantTradeNo: 'PAY20250101ABCD1234',
    });
  });

  it('未付款時其餘欄位留空', async () => {
    respond({
      RtnCode: 1,
      RtnMsg: '成功',
      MerchantID: '3002607',
      OrderInfo: { MerchantTradeNo: 'PAY20250101ABCD1234', TradeStatus: '0' },
    });

    await expect(
      service.queryTrade('PAY20250101ABCD1234', BRAND_CREDENTIALS),
    ).resolves.toEqual({
      MerchantTradeNo: 'PAY20250101ABCD1234',
      PaymentDate: '',
      PaymentTypeChargeFee: '',
      TradeAmt: '',
      TradeNo: '',
      TradeStatus: '0',
    });
  });

  it('查無交易時回傳查無交易狀態，不當成查詢失敗', async () => {
    respond({ RtnCode: 10000185, RtnMsg: 'Cant not find the trade data' });

    await expect(
      service.queryTrade('PAY20250101ABCD1234', BRAND_CREDENTIALS),
    ).resolves.toEqual({
      MerchantTradeNo: 'PAY20250101ABCD1234',
      PaymentDate: '',
      PaymentTypeChargeFee: '',
      TradeAmt: '',
      TradeNo: '',
      TradeStatus: '10200047',
    });
  });

  it.each([
    ['查詢失敗', { RtnCode: 5100058, RtnMsg: '找不到對應的Token資料' }],
    ['沒有交易狀態', { RtnCode: 1, RtnMsg: '成功', OrderInfo: {} }],
  ])('%s時丟出錯誤，不當成未付款', async (_, data) => {
    respond(data);

    await expect(
      service.queryTrade('PAY20250101ABCD1234', BRAND_CREDENTIALS),
    ).rejects.toThrow();
  });
});
