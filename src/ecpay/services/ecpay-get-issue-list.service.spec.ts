import { of } from 'rxjs';

import { TEST_INVOICE_CREDENTIALS } from '../../../test/ecpay-merchants.js';
import type { GetIssueListEcpayInvoice } from '../dto/get-issue-list-ecpay.dto.js';
import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
} from '../utils/ecpay.js';
import type * as EcpayUtils from '../utils/ecpay.js';

import { EcpayGetIssueListService } from './ecpay-get-issue-list.service.js';

import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';

const sleep = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof EcpayUtils>()),
  sleep,
}));

const config: Record<string, string> = {
  ECPAY_OPERATION_MODE: 'Test',
};

const invoicesOf = (from: number, count: number): GetIssueListEcpayInvoice[] =>
  Array.from({ length: count }, (_, index) => ({
    IIS_Create_Date: '2026-11-05 10:00:00',
    IIS_Invalid_Status: '0',
    IIS_Issue_Status: '1',
    IIS_Number: `AB${from + index}`,
    IIS_Relate_Number: `relate${from + index}`,
    IIS_Sales_Amount: 105,
  }));

describe('EcpayGetIssueListService.listIssued', () => {
  const post = vi.fn();
  const service = new EcpayGetIssueListService(
    {
      get: (key: string) => config[key],
      getOrThrow: (key: string) => config[key],
    } as unknown as ConfigService,
    { post } as unknown as HttpService,
  );

  const respond = (data: object, transCode = 1) =>
    post.mockReturnValueOnce(
      of({
        data: {
          Data: encryptData(
            encodeURIComponent(
              JSON.stringify({ RtnCode: 1, RtnMsg: '', ...data }),
            ),
            TEST_INVOICE_CREDENTIALS.hashKey,
            TEST_INVOICE_CREDENTIALS.hashIv,
          ),
          TransCode: transCode,
          TransMsg: '傳輸失敗',
        },
      }),
    );

  const sent = () =>
    post.mock.calls.map(([, body]) =>
      JSON.parse(
        decodeUrlEncoded(
          decryptData(
            body.Data,
            TEST_INVOICE_CREDENTIALS.hashKey,
            TEST_INVOICE_CREDENTIALS.hashIv,
          ),
        ),
      ),
    );

  const list = () =>
    service.listIssued(TEST_INVOICE_CREDENTIALS, '2026-10-31', '2026-12-10');

  beforeEach(() => {
    post.mockReset();
    sleep.mockClear();
  });

  it('依序翻完所有頁，每頁之間間隔', async () => {
    respond({ TotalCount: 250, InvoiceData: invoicesOf(0, 200) });
    respond({ TotalCount: 250, InvoiceData: invoicesOf(200, 50) });

    expect(await list()).toEqual(invoicesOf(0, 250));
    expect(post.mock.calls[0][0]).toBe(
      'https://einvoice-stage.ecpay.com.tw/B2CInvoice/GetIssueList',
    );
    expect(sent()).toEqual(
      [1, 2].map((ShowingPage) => ({
        BeginDate: '2026-10-31',
        DataType: 1,
        EndDate: '2026-12-10',
        MerchantID: '2000132',
        NumPerPage: 200,
        ShowingPage,
      })),
    );
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('翻頁途中有新開立的發票時，重複的只算一次', async () => {
    respond({ TotalCount: 250, InvoiceData: invoicesOf(0, 200) });
    respond({ TotalCount: 251, InvoiceData: invoicesOf(199, 51) });

    expect(await list()).toEqual(invoicesOf(0, 250));
  });

  it('沒有發票時回空清單', async () => {
    respond({ TotalCount: 0, InvoiceData: null });

    expect(await list()).toEqual([]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['不足', []],
    ['一直回同一頁', invoicesOf(0, 200)],
    ['超過', invoicesOf(200, 60)],
  ])('取得的筆數和總數不符（%s）時丟錯', async (_, secondPage) => {
    respond({ TotalCount: 250, InvoiceData: invoicesOf(0, 200) });
    respond({ TotalCount: 250, InvoiceData: secondPage });

    await expect(list()).rejects.toThrow('應有 250 張');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('Data 沒加密、直接是物件時照樣讀取', async () => {
    const respondPlain = (data: object) =>
      post.mockReturnValueOnce(
        of({ data: { Data: data, TransCode: 1, TransMsg: '' } }),
      );

    respondPlain({
      RtnCode: 1,
      RtnMsg: '',
      TotalCount: 2,
      InvoiceData: invoicesOf(0, 2),
    });
    expect(await list()).toEqual(invoicesOf(0, 2));

    respondPlain({ RtnCode: 2, RtnMsg: '查無資料' });
    await expect(list()).rejects.toEqual(new EcpayRejectedError('查無資料'));
  });

  it('RtnCode 或 TransCode 不是 1 時丟 EcpayRejectedError', async () => {
    respond({ RtnCode: 2, RtnMsg: '查無資料' });
    await expect(list()).rejects.toEqual(new EcpayRejectedError('查無資料'));

    respond({}, 0);
    await expect(list()).rejects.toEqual(new EcpayRejectedError('傳輸失敗'));
  });
});
