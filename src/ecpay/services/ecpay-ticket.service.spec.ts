import { of, throwError } from 'rxjs';

import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
} from '../utils/ecpay.js';

import {
  EcpayTicketService,
  toTicketItemName,
} from './ecpay-ticket.service.js';

import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';

// https://developers.ecpay.com.tw/32150/
const config: Record<string, string> = {
  ECPAY_BASE_MERCHANT_ID: '3085676',
  ECPAY_BASE_RETURN_URL: 'https://api.example.com/api/ecpay/return',
  ECPAY_OPERATION_MODE: 'Test',
  ECPAY_TICKET_HASH_IV: '37a0ad3c6ffa428b',
  ECPAY_TICKET_HASH_KEY: '7b53896b742849d3',
};

const post = vi.fn();
const serviceWith = (values: Record<string, string | undefined>) =>
  new EcpayTicketService(
    {
      get: (key: string) => values[key],
      getOrThrow: (key: string) => values[key],
    } as unknown as ConfigService,
    { post } as unknown as HttpService,
  );
const service = serviceWith(config);

const respond = (data: unknown, transCode = 1, transMsg = '') =>
  post.mockReturnValueOnce(
    of({
      data: {
        Data: encryptData(
          encodeURIComponent(JSON.stringify(data)),
          config.ECPAY_TICKET_HASH_KEY,
          config.ECPAY_TICKET_HASH_IV,
        ),
        TransCode: transCode,
        TransMsg: transMsg,
      },
    }),
  );

const sentRequest = () => {
  const [url, body] = post.mock.calls[0];
  const json = decodeUrlEncoded(
    decryptData(
      body.Data,
      config.ECPAY_TICKET_HASH_KEY,
      config.ECPAY_TICKET_HASH_IV,
    ),
  );

  return { url, body, json, data: JSON.parse(json) };
};

beforeEach(() => {
  post.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-01T04:00:00Z'));
});
afterEach(() => vi.useRealTimers());

it('有獨立的票券特店時以它發行，不用品牌的金流特店', async () => {
  respond({ RtnCode: 1, RtnMsg: '成功' });

  await serviceWith({
    ...config,
    ECPAY_BASE_MERCHANT_ID: '3002607',
    ECPAY_TICKET_MERCHANT_ID: '3085676',
  }).issue('TRADE', [{ name: '拿鐵', price: 100, count: 1 }]);

  expect(sentRequest()).toMatchObject({
    body: { MerchantID: '3085676' },
    data: { MerchantID: '3085676' },
  });
});

describe('EcpayTicketService 通知', () => {
  const notify = (data: unknown, overrides: Record<string, unknown> = {}) => {
    const json = JSON.stringify(data);

    return {
      PlatformID: null,
      MerchantID: config.ECPAY_BASE_MERCHANT_ID,
      RqHeader: { Timestamp: 1735704000 },
      Data: encryptData(
        encodeURIComponent(json),
        config.ECPAY_TICKET_HASH_KEY,
        config.ECPAY_TICKET_HASH_IV,
      ),
      CheckMacValue: service.generateCheckMacValue(json),
      ...overrides,
    };
  };

  it('驗證通過時回傳特店交易編號', () => {
    expect(
      service.parseNotification(
        notify({ MerchantTradeNo: 'PAY1', RefundAmount: 100 }),
      ),
    ).toEqual({ MerchantTradeNo: 'PAY1' });
  });

  it.each([
    ['檢查碼不符', notify({ MerchantTradeNo: 'PAY1' }, { CheckMacValue: 'X' })],
    ['別的特店', notify({ MerchantTradeNo: 'PAY1' }, { MerchantID: '1' })],
    ['無法解密', notify({ MerchantTradeNo: 'PAY1' }, { Data: 'AAAA' })],
    ['沒有交易編號', notify({ RefundAmount: 100 })],
    ['不是物件', 'PAY1'],
  ])('%s時不採用', (_, body) => {
    expect(service.parseNotification(body)).toBeNull();
  });

  it('沒有設定金鑰時不採用', () => {
    expect(
      serviceWith({
        ...config,
        ECPAY_TICKET_HASH_IV: undefined,
        ECPAY_TICKET_HASH_KEY: undefined,
      }).parseNotification(notify({ MerchantTradeNo: 'PAY1' })),
    ).toBeNull();
  });

  it('回應加密並附檢查碼', () => {
    const reply = service.toNotificationReply(true);
    const json = decodeUrlEncoded(
      decryptData(
        reply.Data!,
        config.ECPAY_TICKET_HASH_KEY,
        config.ECPAY_TICKET_HASH_IV,
      ),
    );

    expect(reply).toMatchObject({
      CheckMacValue: service.generateCheckMacValue(json),
      MerchantID: config.ECPAY_BASE_MERCHANT_ID,
      RpHeader: { Timestamp: 1735704000 },
      TransCode: 1,
    });
    expect(JSON.parse(json)).toMatchObject({ RtnCode: 1 });
    expect(service.toNotificationReply(false).TransCode).not.toBe(1);
  });
});

describe('EcpayTicketService.generateCheckMacValue', () => {
  it('和官方文件的範例一致', () => {
    expect(
      service.generateCheckMacValue(
        '{"MerchantID":"3085676","MerchantTradeNo":"CX202202221540568521"}',
      ),
    ).toBe('CE67BBD259EE38BA1C7FB7CC88C3BD91D3F082B46EAEBD4E4E5F2184CB23349A');
  });
});

describe('toTicketItemName', () => {
  it.each([
    ['拿鐵', '拿鐵商品兌換券'],
    ['燕麥奶 拿鐵（大）', '燕麥奶拿鐵大商品兌換券'],
    ['Café Latte #1', 'CafeLatte1商品兌換券'],
    [
      '一二三四五六七八九十一二三四五六七八九十',
      '一二三四五六七八九十一二三四五商品兌換券',
    ],
  ])('%s 轉成綠界接受的 %s', (name, expected) => {
    expect(toTicketItemName(name)).toBe(expected);
  });
});

describe('EcpayTicketService.issue', () => {
  it('以付款的交易編號發行純序號票券，檢查碼以加密前的資料計算', async () => {
    respond({ RtnCode: 1, RtnMsg: 'success' });

    await service.issue('PAY20250101ABCD1234', [
      { name: '拿鐵', price: 110, count: 9 },
    ]);

    const { url, body, json, data } = sentRequest();
    expect(url).toBe('https://ecticket-stage.ecpay.com.tw/api/Ticket/Issue');
    expect(body).toMatchObject({
      PlatformID: null,
      MerchantID: '3085676',
      RqHeader: { Timestamp: 1735704000 },
      CheckMacValue: service.generateCheckMacValue(json),
    });
    expect(data).toEqual({
      MerchantID: '3085676',
      MerchantTradeNo: 'PAY20250101ABCD1234',
      IssueType: '4',
      RefundNotifyURL: 'https://api.example.com/api/ecpay/ticket/refund',
      UseStatusNotifyURL: 'https://api.example.com/api/ecpay/ticket/status',
      Operator: 'system',
      TicketInfo: [
        { ItemName: '拿鐵商品兌換券', TicketPrice: 110, TicketAmount: 9 },
      ],
    });
  });

  it('正式環境送到正式網址', async () => {
    respond({ RtnCode: 1, RtnMsg: 'success' });

    await serviceWith({ ...config, ECPAY_OPERATION_MODE: 'Production' }).issue(
      'PAY20250101ABCD1234',
      [{ name: '拿鐵', price: 110, count: 1 }],
    );

    expect(sentRequest().url).toBe(
      'https://ecticket.ecpay.com.tw/api/Ticket/Issue',
    );
  });

  it('沒有設定票券金鑰時不送出', async () => {
    const unset = serviceWith({ ...config, ECPAY_TICKET_HASH_KEY: undefined });

    expect(unset.isAvailable).toBe(false);
    await expect(unset.redeem('123456789012345678')).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('EcpayTicketService.findOrder', () => {
  it('回傳每張券的序號、核銷代碼與狀態', async () => {
    respond({
      RtnCode: 1,
      RtnMsg: 'success',
      Status: 1,
      Remark: '',
      EscrowExpiredDate: '20260625',
      TicketList: [
        {
          TicketNo: 'CX12345600001',
          WriteOffNo: '123456789012345678',
          ItemName: '拿鐵商品兌換券',
          TicketAmount: 110,
          UseStatus: 1,
        },
        {
          TicketNo: 'CX12345600002',
          WriteOffNo: '123456789012345679',
          ItemName: '拿鐵商品兌換券',
          TicketAmount: 110,
          UseStatus: 2,
        },
      ],
    });

    await expect(service.findOrder('PAY20250101ABCD1234')).resolves.toEqual({
      status: 'issued',
      remark: null,
      escrowExpiredDate: '20260625',
      tickets: [
        {
          ticketNo: 'CX12345600001',
          writeOffNo: '123456789012345678',
          itemName: '拿鐵商品兌換券',
          price: 110,
          status: 'unused',
        },
        {
          ticketNo: 'CX12345600002',
          writeOffNo: '123456789012345679',
          itemName: '拿鐵商品兌換券',
          price: 110,
          status: 'redeemed',
        },
      ],
    });
    expect(sentRequest().url).toBe(
      'https://ecticket-stage.ecpay.com.tw/api/Ticket/QueryOrderInfo',
    );
  });

  it('發行失敗時帶回綠界的原因', async () => {
    respond({ RtnCode: 1, RtnMsg: 'success', Status: 2, Remark: '金額不符' });

    await expect(service.findOrder('PAY20250101ABCD1234')).resolves.toEqual({
      status: 'failed',
      remark: '金額不符',
      escrowExpiredDate: null,
      tickets: [],
    });
  });

  it.each([
    ['發行狀態不明', { Status: 9 }],
    [
      '缺少核銷代碼',
      {
        Status: 1,
        TicketList: [
          {
            TicketNo: 'CX12345600001',
            ItemName: '拿鐵商品兌換券',
            TicketAmount: 110,
            UseStatus: 1,
          },
        ],
      },
    ],
  ])('%s時丟出錯誤', async (_, data) => {
    respond({ RtnCode: 1, RtnMsg: 'success', ...data });

    await expect(service.findOrder('PAY20250101ABCD1234')).rejects.toThrow();
  });
});

describe('EcpayTicketService 核銷與退券', () => {
  it.each([
    [
      '核銷',
      () => service.redeem('123456789012345678'),
      'WriteOff',
      { WriteOffNo: '123456789012345678', Action: '1' },
    ],
    [
      '取消核銷',
      () => service.cancelRedemption('123456789012345678'),
      'WriteOff',
      { WriteOffNo: '123456789012345678', Action: '2' },
    ],
    [
      '退券不收手續費',
      () => service.refund('CX12345600001'),
      'Refund',
      { TicketNo: 'CX12345600001', Action: '1', HandlingFee: 0 },
    ],
  ])('%s', async (_, call, path, expected) => {
    respond({ RtnCode: 1, RtnMsg: 'success' });

    await call();

    const { url, data } = sentRequest();
    expect(url).toBe(`https://ecticket-stage.ecpay.com.tw/api/Ticket/${path}`);
    expect(data).toEqual({
      MerchantID: '3085676',
      Operator: 'system',
      ...expected,
    });
  });

  it.each([
    ['傳輸層', { RtnCode: 1, RtnMsg: '' }, 0, '檢查碼錯誤'],
    ['業務層', { RtnCode: 10300066, RtnMsg: '票券已核銷' }, 1, ''],
  ])('綠界在%s拒絕時丟出 EcpayRejectedError', async (_, data, code, msg) => {
    respond(data, code, msg);

    await expect(service.redeem('123456789012345678')).rejects.toBeInstanceOf(
      EcpayRejectedError,
    );
  });

  it('連線失敗時不當成綠界拒絕，因為可能已經核銷', async () => {
    post.mockReturnValueOnce(throwError(() => new Error('timeout')));

    const error = await service
      .redeem('123456789012345678')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EcpayRejectedError);
  });
});
