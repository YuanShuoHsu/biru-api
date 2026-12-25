import { firstValueFrom } from 'rxjs';

import type { QueryCreditDetailEcpayResponseDto } from '../dto/query-credit-detail-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { EcpayBaseService } from './ecpay-base.service.js';
import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';
import { EcpayRateLimitedError } from './ecpay-query-trade-info.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';

const ECPAY_QUERY_CREDIT_DETAIL_API_URL =
  'https://payment.ecpay.com.tw/CreditDetail/QueryTrade/V2';

@Injectable()
export class EcpayQueryCreditDetailService {
  private readonly mode: EcpayMode;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly ecpayBaseService: EcpayBaseService,
  ) {
    this.mode = getEcpayMode(configService);
  }

  /** 與 DoAction 一樣沒有測試環境，且商家檢查碼要另外從綠界後台取得 */
  isAvailable({ creditCheckCode }: EcpayCredentials): boolean {
    return this.mode !== 'Test' && !!creditCheckCode;
  }

  async queryCreditDetail(
    params: { amount: number; authorizationNo: string },
    credentials: EcpayCredentials,
  ): Promise<QueryCreditDetailEcpayResponseDto> {
    const payload: Record<string, string> = {
      CreditAmount: String(params.amount),
      CreditCheckCode: credentials.creditCheckCode!,
      CreditRefundId: params.authorizationNo,
      MerchantID: credentials.merchantId,
    };
    payload.CheckMacValue = this.ecpayBaseService.generateCheckMacValue(
      payload,
      credentials,
    );

    const { data } = await firstValueFrom(
      this.httpService.post<QueryCreditDetailEcpayResponseDto | string>(
        ECPAY_QUERY_CREDIT_DETAIL_API_URL,
        new URLSearchParams(payload).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      ),
    ).catch((error: AxiosError) => {
      if (error.response?.status === 403) throw new EcpayRateLimitedError();
      throw error;
    });

    const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data;

    if (!parsed || typeof parsed !== 'object' || !('RtnValue' in parsed))
      throw new Error(
        `Unexpected query credit detail response: ${JSON.stringify(data)}`,
      );

    return parsed as QueryCreditDetailEcpayResponseDto;
  }
}
