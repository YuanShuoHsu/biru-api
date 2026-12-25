import { firstValueFrom } from 'rxjs';

import type { QueryTradeInfoEcpayResponseDto } from '../dto/query-trade-info-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { EcpayBaseService } from './ecpay-base.service.js';
import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';

const getEcpayQueryTradeInfoApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://payment-stage.ecpay.com.tw/Cashier/QueryTradeInfo/V5'
    : 'https://payment.ecpay.com.tw/Cashier/QueryTradeInfo/V5';
};

export class EcpayRateLimitedError extends Error {
  constructor() {
    super('ECPay query trade info rate limited');
  }
}

@Injectable()
export class EcpayQueryTradeInfoService {
  private readonly apiUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly ecpayBaseService: EcpayBaseService,
  ) {
    this.apiUrl = getEcpayQueryTradeInfoApiUrl(getEcpayMode(configService));
  }

  async queryTradeInfo(
    merchantTradeNo: string,
    credentials: EcpayCredentials,
  ): Promise<QueryTradeInfoEcpayResponseDto> {
    const params: Record<string, string> = {
      MerchantID: credentials.merchantId,
      MerchantTradeNo: merchantTradeNo,
      TimeStamp: String(Math.floor(Date.now() / 1000)),
    };
    params.CheckMacValue = this.ecpayBaseService.generateCheckMacValue(
      params,
      credentials,
    );

    const { data } = await firstValueFrom(
      this.httpService.post<string>(
        this.apiUrl,
        new URLSearchParams(params).toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
      ),
    ).catch((error: AxiosError) => {
      if (error.response?.status === 403) throw new EcpayRateLimitedError();
      throw error;
    });

    const parsed = Object.fromEntries(
      new URLSearchParams(data),
    ) as QueryTradeInfoEcpayResponseDto;

    if (!parsed.TradeStatus)
      throw new Error(`Unexpected query trade info response: ${data}`);

    if (!this.ecpayBaseService.isCheckMacValueValid(parsed, credentials))
      throw new Error(
        `Invalid CheckMacValue on query trade info response for ${merchantTradeNo}`,
      );

    return parsed;
  }
}
