import type { AddressInfo } from 'node:net';

import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import request from 'supertest';

import { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';
import {
  decodeUrlEncoded,
  decryptData,
  encryptData,
} from '../ecpay/utils/ecpay.js';

import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';
import { PrepaidTicketNotificationsController } from './prepaid-ticket-notifications.controller.js';

import { HttpService } from '@nestjs/axios';

const config: Record<string, string> = {
  ECPAY_BASE_MERCHANT_ID: '3085676',
  ECPAY_BASE_RETURN_URL: 'https://api.example.com/api/ecpay/return',
  ECPAY_OPERATION_MODE: 'Test',
  ECPAY_TICKET_HASH_IV: '37a0ad3c6ffa428b',
  ECPAY_TICKET_HASH_KEY: '7b53896b742849d3',
};
const KEYS = [
  config.ECPAY_TICKET_HASH_KEY,
  config.ECPAY_TICKET_HASH_IV,
] as const;

// https://developers.ecpay.com.tw/32228/
// https://developers.ecpay.com.tw/46921/
describe.each(['refund', 'status'])('綠界票券 %s 通知', (kind) => {
  const syncByMerchantTradeNo = vi.fn();
  const get = (key: string) => config[key];
  let app: INestApplication;
  let ticketService: EcpayTicketService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PrepaidTicketNotificationsController],
      providers: [
        EcpayTicketService,
        { provide: ConfigService, useValue: { get, getOrThrow: get } },
        { provide: HttpService, useValue: {} },
        {
          provide: PrepaidTicketIssueService,
          useValue: { syncByMerchantTradeNo },
        },
      ],
    }).compile();
    moduleRef.useLogger(false);
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    ticketService = app.get(EcpayTicketService);
  });

  afterAll(() => app.close());

  beforeEach(() => {
    syncByMerchantTradeNo.mockReset().mockResolvedValue(true);
  });

  const notify = async (overrides: object = {}) => {
    const json = JSON.stringify({ MerchantTradeNo: 'PAY1' });
    const { port } = app.getHttpServer().address() as AddressInfo;
    const { body } = await request(`http://127.0.0.1:${port}`)
      .post(`/ecpay/ticket/${kind}`)
      .send({
        CheckMacValue: ticketService.generateCheckMacValue(json),
        Data: encryptData(encodeURIComponent(json), ...KEYS),
        MerchantID: config.ECPAY_BASE_MERCHANT_ID,
        RqHeader: { Timestamp: 1767225600 },
        ...overrides,
      })
      .expect(200);

    return body as { Data?: string; TransCode: number };
  };

  it('驗證通過後重新查詢該筆訂單，並回覆綠界已收到', async () => {
    const reply = await notify();

    expect(syncByMerchantTradeNo).toHaveBeenCalledExactlyOnceWith('PAY1');
    expect(reply.TransCode).toBe(1);
    expect(
      JSON.parse(decodeUrlEncoded(decryptData(reply.Data!, ...KEYS))),
    ).toMatchObject({ RtnCode: 1 });
  });

  it('檢查碼不符時不查詢，也不回成功', async () => {
    expect((await notify({ CheckMacValue: 'X' })).TransCode).not.toBe(1);
    expect(syncByMerchantTradeNo).not.toHaveBeenCalled();
  });

  it('找不到訂單時仍回已收到，綠界不用一直重送', async () => {
    syncByMerchantTradeNo.mockResolvedValue(false);

    expect((await notify()).TransCode).toBe(1);
  });

  it('處理失敗時不回成功，等綠界重送', async () => {
    syncByMerchantTradeNo.mockRejectedValue(new Error('timeout'));

    expect((await notify()).TransCode).not.toBe(1);
  });
});
