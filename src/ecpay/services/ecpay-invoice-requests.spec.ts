import { of } from 'rxjs';

import { TEST_INVOICE_CREDENTIALS } from '../../../test/ecpay-merchants.js';
import { GetInvoiceWordSettingEcpayInvoiceTerm } from '../dto/get-invoice-word-setting-ecpay.dto.js';
import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
} from '../utils/ecpay.js';

import { EcpayAddInvoiceWordSettingService } from './ecpay-add-invoice-word-setting.service.js';
import { EcpayAllowanceInvoiceService } from './ecpay-allowance-invoice.service.js';
import { EcpayCheckBarcodeService } from './ecpay-check-barcode.service.js';
import { EcpayGetGovInvoiceWordSettingService } from './ecpay-get-gov-invoice-word-setting.service.js';
import { EcpayGetInvoiceWordSettingService } from './ecpay-get-invoice-word-setting.service.js';
import { EcpayGetIssueInvoiceService } from './ecpay-get-issue-invoice.service.js';
import { EcpayInvalidAllowanceService } from './ecpay-invalid-allowance.service.js';
import { EcpayInvalidInvoiceService } from './ecpay-invalid-invoice.service.js';
import { EcpayInvoicePrintService } from './ecpay-invoice-print.service.js';
import {
  EcpayInvoiceNotIssuedError,
  EcpayIssueInvoiceService,
} from './ecpay-issue-invoice.service.js';
import { EcpayUpdateInvoiceWordStatusService } from './ecpay-update-invoice-word-status.service.js';

import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';

const { hashIv, hashKey, merchantId } = TEST_INVOICE_CREDENTIALS;
const TIMESTAMP = 1767225600;

const post = vi.fn();
const get = vi.fn();
const http = { get, post } as unknown as HttpService;
const configOf = (mode: 'Production' | 'Test') =>
  ({ get: () => mode, getOrThrow: () => mode }) as unknown as ConfigService;

const respond = (data: object, transCode = 1) =>
  post.mockReturnValueOnce(
    of({
      data: {
        Data: encryptData(
          encodeURIComponent(JSON.stringify(data)),
          hashKey,
          hashIv,
        ),
        TransCode: transCode,
        TransMsg: '傳輸失敗',
      },
    }),
  );

const sent = () => {
  const [url, body] = post.mock.calls[0];

  return {
    data: JSON.parse(
      decodeUrlEncoded(decryptData(body.Data, hashKey, hashIv)),
    ) as unknown,
    envelope: { MerchantID: body.MerchantID, RqHeader: body.RqHeader },
    url,
  };
};

const allowance = {
  AllowanceAmount: 100,
  AllowanceNotify: 'E' as const,
  InvoiceDate: '2026-01-01',
  InvoiceNo: 'AB12345678',
  Items: [
    {
      ItemAmount: 100,
      ItemCount: 1,
      ItemName: "拿鐵 50% (冰) & 'extra'",
      ItemPrice: 100,
      ItemSeq: 1,
      ItemWord: '份',
    },
  ],
  NotifyMail: 'a+b@example.com',
};
const invalid = {
  InvoiceDate: '2026-01-01',
  InvoiceNo: 'AB12345678',
  Reason: '客人取消訂單',
};
const track = {
  InvoiceEnd: '12345699',
  InvoiceHeader: 'AB',
  InvoiceStart: '12345650',
  InvoiceTerm: 1,
  InvType: '07',
};

const invalidAllowance = {
  AllowanceNo: '2026080100000001',
  InvoiceNo: 'AB12345678',
  Reason: '與退款紀錄不符',
};

const REQUESTS = [
  {
    call: (config: ConfigService) =>
      new EcpayAllowanceInvoiceService(config, http).allowanceInvoice(
        TEST_INVOICE_CREDENTIALS,
        allowance,
      ),
    name: '開立折讓',
    payload: allowance,
    path: 'Allowance',
    rejects: true,
  },
  {
    call: (config: ConfigService) =>
      new EcpayInvalidInvoiceService(config, http).invalidInvoice(
        TEST_INVOICE_CREDENTIALS,
        invalid,
      ),
    name: '作廢發票',
    payload: invalid,
    path: 'Invalid',
    rejects: true,
  },
  {
    call: (config: ConfigService) =>
      new EcpayInvalidAllowanceService(config, http).invalidAllowance(
        TEST_INVOICE_CREDENTIALS,
        invalidAllowance,
      ),
    name: '作廢折讓',
    payload: invalidAllowance,
    path: 'AllowanceInvalid',
    rejects: true,
  },
  {
    call: (config: ConfigService) =>
      new EcpayGetIssueInvoiceService(config, http).getIssue(
        TEST_INVOICE_CREDENTIALS,
        { RelateNumber: 'relate' },
      ),
    name: '查詢發票',
    payload: { RelateNumber: 'relate' },
    path: 'GetIssue',
    rejects: true,
  },
  {
    call: (config: ConfigService) =>
      new EcpayIssueInvoiceService(config, http).issueInvoice(
        TEST_INVOICE_CREDENTIALS,
        { RelateNumber: 'relate' } as never,
      ),
    name: '開立發票',
    payload: { RelateNumber: 'relate' },
    path: 'Issue',
    rejects: false,
  },
  {
    call: (config: ConfigService) =>
      new EcpayUpdateInvoiceWordStatusService(
        config,
        http,
      ).updateInvoiceWordStatus(TEST_INVOICE_CREDENTIALS, 'track'),
    name: '啟用字軌',
    payload: { InvoiceStatus: 2, TrackID: 'track' },
    path: 'UpdateInvoiceWordStatus',
    rejects: false,
  },
  {
    call: (config: ConfigService) =>
      new EcpayGetInvoiceWordSettingService(config, http).getInvoiceWordSetting(
        TEST_INVOICE_CREDENTIALS,
        {
          invoiceTerm: GetInvoiceWordSettingEcpayInvoiceTerm.All,
          rocYear: '115',
          timestamp: TIMESTAMP,
        },
      ),
    name: '查詢字軌',
    payload: {
      InvoiceCategory: 1,
      InvoiceTerm: 0,
      InvoiceYear: '115',
      InvType: '07',
      UseStatus: 0,
    },
    path: 'GetInvoiceWordSetting',
    rejects: false,
  },
  {
    call: (config: ConfigService) =>
      new EcpayGetGovInvoiceWordSettingService(
        config,
        http,
      ).getGovInvoiceWordSetting(TEST_INVOICE_CREDENTIALS, {
        rocYear: '115',
        timestamp: TIMESTAMP,
      }),
    name: '查詢財政部配號',
    payload: { InvoiceYear: '115' },
    path: 'GetGovInvoiceWordSetting',
    rejects: false,
  },
  {
    call: (config: ConfigService) =>
      new EcpayAddInvoiceWordSettingService(config, http).addInvoiceWordSetting(
        TEST_INVOICE_CREDENTIALS,
        { invoiceInfo: track as never, rocYear: '115', timestamp: TIMESTAMP },
      ),
    name: '新增字軌',
    payload: {
      ...track,
      InvoiceCategory: '1',
      InvoiceYear: '115',
      ProductServiceId: '',
    },
    path: 'AddInvoiceWordSetting',
    rejects: false,
  },
];

beforeEach(() => {
  post.mockReset();
  get.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(TIMESTAMP * 1000);
});
afterEach(() => vi.useRealTimers());

// https://developers.ecpay.com.tw/7896/
describe.each(REQUESTS)('綠界電子發票：$name', ({ call, path, payload }) => {
  it.each([
    ['Test', 'https://einvoice-stage.ecpay.com.tw'],
    ['Production', 'https://einvoice.ecpay.com.tw'],
  ] as const)('%s 模式加密送到對應的網址', async (mode, origin) => {
    const response = { RtnCode: 1, RtnMsg: '100% 成功 + ok' };
    respond(response);

    await expect(call(configOf(mode))).resolves.toEqual(response);
    expect(sent()).toEqual({
      data: { ...payload, MerchantID: merchantId },
      envelope: {
        MerchantID: merchantId,
        RqHeader: { Timestamp: TIMESTAMP },
      },
      url: `${origin}/B2CInvoice/${path}`,
    });
  });

  it('綠界沒有收下時丟錯', async () => {
    respond({}, 0);

    await expect(call(configOf('Test'))).rejects.toThrow('傳輸失敗');
  });
});

it.each(REQUESTS.filter(({ rejects }) => rejects))(
  '$name被綠界拒絕時丟 EcpayRejectedError',
  async ({ call }) => {
    respond({ RtnCode: 1600003, RtnMsg: '無發票號碼資料' });

    await expect(call(configOf('Test'))).rejects.toMatchObject({
      message: '無發票號碼資料',
      name: EcpayRejectedError.name,
    });
  },
);

it.each(REQUESTS.filter(({ rejects }) => !rejects))(
  '$name被綠界拒絕時把代碼交給呼叫端判斷',
  async ({ call }) => {
    const response = { RtnCode: 5070350, RtnMsg: '無可用字軌' };
    respond(response);

    await expect(call(configOf('Test'))).resolves.toEqual(response);
  },
);

it('開立發票沒有被綠界收下時，用可以重開的錯誤類型', async () => {
  respond({}, 0);

  await expect(
    new EcpayIssueInvoiceService(configOf('Test'), http).issueInvoice(
      TEST_INVOICE_CREDENTIALS,
      {} as never,
    ),
  ).rejects.toBeInstanceOf(EcpayInvoiceNotIssuedError);
});

describe('EcpayCheckBarcodeService.checkBarcode', () => {
  const check = () =>
    new EcpayCheckBarcodeService(configOf('Test'), http).checkBarcode(
      TEST_INVOICE_CREDENTIALS,
      '/ABC+123',
    );

  it.each([
    ['Y', true],
    ['N', false],
  ])('IsExist 為 %s 時回 %s', async (IsExist, expected) => {
    respond({ IsExist, RtnCode: 1 });

    await expect(check()).resolves.toBe(expected);
    expect(sent()).toMatchObject({
      data: { BarCode: '/ABC+123', MerchantID: merchantId },
      url: 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/CheckBarcode',
    });
  });

  it('財政部系統維護時丟錯，不當成條碼不存在', async () => {
    respond({ RtnCode: 9000001, RtnMsg: '系統維護中' });

    await expect(check()).rejects.toThrow('系統維護中');
  });
});

describe('EcpayInvoicePrintService', () => {
  const service = new EcpayInvoicePrintService(configOf('Test'), http);

  it.each([
    ['正本', false, {}],
    ['補印', true, { IsReprintInvoice: 'Y' }],
  ])('%s以台灣日期送出，只有補印才帶補印旗標', async (_, reprint, flags) => {
    respond({ InvoiceHtml: 'https://print', RtnCode: 1 });

    await expect(
      service.getPrintUrl(
        TEST_INVOICE_CREDENTIALS,
        'AB12345678',
        new Date('2025-12-31T16:30:00Z'),
        reprint,
      ),
    ).resolves.toBe('https://print');
    expect(sent().data).toEqual({
      InvoiceDate: '2026-01-01',
      InvoiceNo: 'AB12345678',
      IsShowingDetail: 1,
      MerchantID: merchantId,
      PrintStyle: 3,
      ...flags,
    });
  });

  it('綠界拒絕時丟出原因', async () => {
    respond({ RtnCode: 0, RtnMsg: '查無發票' });

    await expect(
      service.getPrintUrl(
        TEST_INVOICE_CREDENTIALS,
        'AB12345678',
        new Date(),
        false,
      ),
    ).rejects.toThrow('查無發票');
  });

  it('列印頁補上綠界的 base，圖片與樣式才載得到', async () => {
    get.mockReturnValueOnce(
      of({ data: '<html><head lang="zh"><img src="/a.png"></head></html>' }),
    );

    await expect(
      service.getPrintHtml('https://einvoice-stage.ecpay.com.tw/print?id=1'),
    ).resolves.toBe(
      '<html><head lang="zh"><base href="https://einvoice-stage.ecpay.com.tw/" /><img src="/a.png"></head></html>',
    );
  });
});
