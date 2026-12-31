import { of } from 'rxjs';

import { TEST_INVOICE_CREDENTIALS } from '../../../test/ecpay-merchants.js';
import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
} from '../utils/ecpay.js';

import { EcpayGetAllowanceListService } from './ecpay-get-allowance-list.service.js';

import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';

const { hashIv, hashKey, merchantId } = TEST_INVOICE_CREDENTIALS;

describe('EcpayGetAllowanceListService.listByInvoice', () => {
  const post = vi.fn();
  const service = new EcpayGetAllowanceListService(
    {
      get: () => 'Test',
      getOrThrow: () => 'Test',
    } as unknown as ConfigService,
    { post } as unknown as HttpService,
  );

  const respond = (data: object, TransCode = 1) =>
    post.mockReset().mockReturnValue(
      of({
        data: {
          Data: encryptData(
            encodeURIComponent(JSON.stringify(data)),
            hashKey,
            hashIv,
          ),
          TransCode,
          TransMsg: '傳輸失敗',
        },
      }),
    );

  const list = () =>
    service.listByInvoice(TEST_INVOICE_CREDENTIALS, {
      invoiceDate: '2026-12-23',
      invoiceNumber: 'AB12345678',
    });

  it('以發票號碼和開立日期查詢，回傳折讓清單', async () => {
    const allowance = {
      IA_Allow_No: '2026122309000001',
      IA_Total_Tax_Amount: 50,
    };
    respond({ AllowanceInfo: [allowance], RtnCode: 1, RtnMsg: '查詢成功' });

    await expect(list()).resolves.toEqual([allowance]);

    const [url, body] = post.mock.calls[0] as [string, { Data: string }];
    expect(url).toBe(
      'https://einvoice-stage.ecpay.com.tw/B2CInvoice/GetAllowanceList',
    );
    expect(
      JSON.parse(decodeUrlEncoded(decryptData(body.Data, hashKey, hashIv))),
    ).toEqual({
      Date: '2026-12-23',
      InvoiceNo: 'AB12345678',
      MerchantID: merchantId,
      SearchType: '1',
    });
  });

  it('沒有折讓時回傳空清單', async () => {
    respond({ AllowanceInfo: null, RtnCode: 1, RtnMsg: '' });

    await expect(list()).resolves.toEqual([]);
  });

  it('綠界回覆失敗時丟出原因', async () => {
    respond({ RtnCode: 0, RtnMsg: '查無資料' });
    await expect(list()).rejects.toThrow(new EcpayRejectedError('查無資料'));

    respond({}, 0);
    await expect(list()).rejects.toThrow(new EcpayRejectedError('傳輸失敗'));
  });
});
