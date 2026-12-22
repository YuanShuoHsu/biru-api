import { isAxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';

import type { DoActionEcpayResponseDto } from '../dto/do-action-ecpay.dto.js';
import { ECPAY_DO_ACTION } from '../dto/do-action-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';
import { serviceUnavailableError } from '../refund-errors.js';

import { EcpayMode } from '../types/ecpay.types.js';

import type { EcpayDoAction } from '../utils/full-card-refund.js';

import { EcpayBaseService } from './ecpay-base.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const ECPAY_DO_ACTION_API_URL =
  'https://payment.ecpay.com.tw/CreditDetail/DoAction';

export type DoActionParams = {
  amount: number;
  merchantTradeNo: string;
  tradeNo: string;
};

export class EcpayResultUnknownError extends Error {
  constructor(cause: unknown) {
    super(
      `ECPay DoAction result unknown: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

@Injectable()
export class EcpayDoActionService {
  private readonly merchantId: string;
  private readonly mode: EcpayMode;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly ecpayBaseService: EcpayBaseService,
  ) {
    this.merchantId = configService.getOrThrow('ECPAY_BASE_MERCHANT_ID');
    this.mode = getEcpayMode(configService);
  }

  get isAvailable(): boolean {
    return this.mode !== 'Test';
  }

  /** 退刷；金額可小於原授權金額（分期與紅利折抵除外，那兩種必須全額退） */
  refund(params: DoActionParams): Promise<DoActionEcpayResponseDto> {
    return this.execute(ECPAY_DO_ACTION.Refund, params);
  }

  async execute(
    action: EcpayDoAction,
    params: DoActionParams,
  ): Promise<DoActionEcpayResponseDto> {
    if (!this.isAvailable)
      throw serviceUnavailableError('cardRefundUnavailable');

    const payload: Record<string, string> = {
      Action: action,
      MerchantID: this.merchantId,
      MerchantTradeNo: params.merchantTradeNo,
      TotalAmount: String(params.amount),
      TradeNo: params.tradeNo,
    };
    payload.CheckMacValue =
      this.ecpayBaseService.generateCheckMacValue(payload);

    const { data } = await firstValueFrom(
      this.httpService.post<string>(
        ECPAY_DO_ACTION_API_URL,
        new URLSearchParams(payload).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      ),
    ).catch((error: unknown) => {
      if (isAxiosError(error) && error.response && error.response.status < 500)
        throw new Error(error.message, { cause: error });

      throw new EcpayResultUnknownError(error);
    });

    const parsed = Object.fromEntries(
      new URLSearchParams(data),
    ) as unknown as DoActionEcpayResponseDto;

    if (!parsed.RtnCode)
      throw new EcpayResultUnknownError(
        new Error(`Unexpected DoAction response: ${data}`),
      );

    if (parsed.RtnCode !== '1') throw new Error(parsed.RtnMsg);

    return parsed;
  }
}
