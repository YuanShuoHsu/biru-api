// https://developers.ecpay.com.tw/29921/
// https://developers.ecpay.com.tw/37942/
// https://developers.ecpay.com.tw/32164/
// https://developers.ecpay.com.tw/29931/
// https://developers.ecpay.com.tw/32228/
// https://developers.ecpay.com.tw/46921/

import * as crypto from 'crypto';

import { firstValueFrom } from 'rxjs';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
} from '../utils/ecpay.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayTicketApiUrl = (mode: EcpayMode): string =>
  mode === 'Test'
    ? 'https://ecticket-stage.ecpay.com.tw/api/Ticket/'
    : 'https://ecticket.ecpay.com.tw/api/Ticket/';

// 電子票券（3）的核銷代碼只印在寄給消費者的 QR code 裡，純序號才查得到
const SERIAL_NUMBER_ISSUE_TYPE = '4';
const OPERATOR = 'system';
const TICKET_NAME_SUFFIX = '商品兌換券';
const TICKET_NAME_MAX_LENGTH = 20;
export const TICKETS_PER_ORDER_MAX = 100;

const TICKET_ISSUE_STATUSES = {
  1: 'issued',
  2: 'failed',
  3: 'processing',
} as const;

const TICKET_USE_STATUSES = {
  1: 'unused',
  2: 'redeemed',
  3: 'refunded',
  4: 'invalid',
} as const;

interface TicketEncryptedResponse {
  TransCode: number;
  TransMsg: string;
  Data: string;
}

interface TicketResult {
  RtnCode: number;
  RtnMsg: string;
}

interface TicketOrderResult extends TicketResult {
  Status: keyof typeof TICKET_ISSUE_STATUSES;
  Remark?: string;
  EscrowExpiredDate?: string;
  TicketList?: {
    TicketNo: string;
    WriteOffNo?: string;
    ItemName: string;
    TicketAmount: number;
    UseStatus: keyof typeof TICKET_USE_STATUSES;
  }[];
}

export interface TicketNotification {
  MerchantTradeNo: string;
}

export interface TicketOrder {
  status: (typeof TICKET_ISSUE_STATUSES)[keyof typeof TICKET_ISSUE_STATUSES];
  remark: string | null;
  escrowExpiredDate: string | null;
  tickets: {
    ticketNo: string;
    writeOffNo: string;
    itemName: string;
    price: number;
    status: (typeof TICKET_USE_STATUSES)[keyof typeof TICKET_USE_STATUSES];
  }[];
}

export const toTicketItemName = (name: string): string =>
  [...name.normalize('NFKD').replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')]
    .slice(0, TICKET_NAME_MAX_LENGTH - TICKET_NAME_SUFFIX.length)
    .join('') + TICKET_NAME_SUFFIX;

@Injectable()
export class EcpayTicketService {
  private readonly merchantId: string;
  private readonly hashKey: string;
  private readonly hashIV: string;
  private readonly apiUrl: string;
  private readonly refundNotifyUrl: string;
  private readonly useStatusNotifyUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.merchantId =
      configService.get('ECPAY_TICKET_MERCHANT_ID') ||
      configService.getOrThrow('ECPAY_BASE_MERCHANT_ID');
    this.hashKey = configService.get('ECPAY_TICKET_HASH_KEY') ?? '';
    this.hashIV = configService.get('ECPAY_TICKET_HASH_IV') ?? '';
    this.apiUrl = getEcpayTicketApiUrl(getEcpayMode(configService));

    const returnUrl = configService.getOrThrow<string>('ECPAY_BASE_RETURN_URL');
    this.refundNotifyUrl = new URL('./ticket/refund', returnUrl).toString();
    this.useStatusNotifyUrl = new URL('./ticket/status', returnUrl).toString();
  }

  get isAvailable(): boolean {
    return !!(this.hashKey && this.hashIV);
  }

  // https://developers.ecpay.com.tw/32236/
  generateCheckMacValue(data: string): string {
    const encoded = encodeURIComponent(
      `${this.hashKey}${data}${this.hashIV}`,
    ).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);

    return crypto
      .createHash('sha256')
      .update(encoded.toLowerCase())
      .digest('hex')
      .toUpperCase();
  }

  parseNotification(body: unknown): TicketNotification | null {
    if (!this.isAvailable || typeof body !== 'object' || !body) return null;

    const { CheckMacValue, Data, MerchantID, TransCode } = body as Record<
      string,
      unknown
    >;
    if (
      MerchantID !== this.merchantId ||
      typeof Data !== 'string' ||
      typeof CheckMacValue !== 'string' ||
      (TransCode !== undefined && TransCode !== 1)
    )
      return null;

    try {
      const data = decodeUrlEncoded(
        decryptData(Data, this.hashKey, this.hashIV),
      );
      const expected = Buffer.from(this.generateCheckMacValue(data));
      const actual = Buffer.from(CheckMacValue);
      if (
        expected.length !== actual.length ||
        !crypto.timingSafeEqual(expected, actual)
      )
        return null;

      const { MerchantTradeNo } = JSON.parse(data) as Record<string, unknown>;

      return typeof MerchantTradeNo === 'string' && MerchantTradeNo
        ? { MerchantTradeNo }
        : null;
    } catch {
      return null;
    }
  }

  // 不是成功的回應，綠界當天會再重送
  toNotificationReply(succeeded: boolean) {
    const data = JSON.stringify(
      succeeded
        ? { RtnCode: 1, RtnMsg: '成功' }
        : { RtnCode: 0, RtnMsg: '處理失敗' },
    );

    return {
      PlatformID: null,
      MerchantID: this.merchantId,
      RpHeader: { Timestamp: Math.floor(Date.now() / 1000) },
      TransCode: succeeded ? 1 : 0,
      TransMsg: succeeded ? 'Success' : 'Fail',
      ...(this.isAvailable && {
        Data: encryptData(encodeURIComponent(data), this.hashKey, this.hashIV),
        CheckMacValue: this.generateCheckMacValue(data),
      }),
    };
  }

  private async post<T extends TicketResult>(
    path: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    if (!this.isAvailable) throw new Error('ECPay ticket keys are not set');

    const data = JSON.stringify({ MerchantID: this.merchantId, ...params });
    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<TicketEncryptedResponse>(
        new URL(path, this.apiUrl).toString(),
        {
          PlatformID: null,
          MerchantID: this.merchantId,
          RqHeader: { Timestamp: Math.floor(Date.now() / 1000) },
          Data: encryptData(
            encodeURIComponent(data),
            this.hashKey,
            this.hashIV,
          ),
          CheckMacValue: this.generateCheckMacValue(data),
        },
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );

    if (TransCode !== 1) throw new EcpayRejectedError(TransMsg);

    const parsed = JSON.parse(
      decodeUrlEncoded(decryptData(Data, this.hashKey, this.hashIV)),
    ) as T;

    if (parsed.RtnCode !== 1) throw new EcpayRejectedError(parsed.RtnMsg);

    return parsed;
  }

  // 只代表綠界收到資料，約 5 分鐘內才發行；結果用 findOrder 查
  async issue(
    merchantTradeNo: string,
    tickets: { name: string; price: number; count: number }[],
  ): Promise<void> {
    await this.post('Issue', {
      MerchantTradeNo: merchantTradeNo,
      IssueType: SERIAL_NUMBER_ISSUE_TYPE,
      RefundNotifyURL: this.refundNotifyUrl,
      UseStatusNotifyURL: this.useStatusNotifyUrl,
      Operator: OPERATOR,
      TicketInfo: tickets.map(({ name, price, count }) => ({
        ItemName: toTicketItemName(name),
        TicketPrice: price,
        TicketAmount: count,
      })),
    });
  }

  async findOrder(merchantTradeNo: string): Promise<TicketOrder> {
    const result = await this.post<TicketOrderResult>('QueryOrderInfo', {
      MerchantTradeNo: merchantTradeNo,
    });
    const status = TICKET_ISSUE_STATUSES[result.Status];
    if (!status)
      throw new Error(
        `Unexpected ticket issue status for ${merchantTradeNo}: ${result.Status}`,
      );

    return {
      status,
      remark: result.Remark || null,
      escrowExpiredDate: result.EscrowExpiredDate || null,
      tickets: (result.TicketList ?? []).map(
        ({ ItemName, TicketAmount, TicketNo, UseStatus, WriteOffNo }) => {
          const useStatus = TICKET_USE_STATUSES[UseStatus];
          if (!useStatus || !WriteOffNo)
            throw new Error(`Unexpected ticket in ${merchantTradeNo}`);

          return {
            ticketNo: TicketNo,
            writeOffNo: WriteOffNo,
            itemName: ItemName,
            price: TicketAmount,
            status: useStatus,
          };
        },
      ),
    };
  }

  async redeem(writeOffNo: string): Promise<void> {
    await this.post('WriteOff', {
      WriteOffNo: writeOffNo,
      Action: '1',
      Operator: OPERATOR,
    });
  }

  // 綠界只在核銷當天 23:59 前接受取消
  async cancelRedemption(writeOffNo: string): Promise<void> {
    await this.post('WriteOff', {
      WriteOffNo: writeOffNo,
      Action: '2',
      Operator: OPERATOR,
    });
  }

  async refund(ticketNo: string): Promise<void> {
    await this.post('Refund', {
      TicketNo: ticketNo,
      Action: '1',
      HandlingFee: 0,
      Operator: OPERATOR,
    });
  }
}
