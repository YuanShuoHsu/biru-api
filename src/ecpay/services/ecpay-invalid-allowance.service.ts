// https://developers.ecpay.com.tw/22086/

import { firstValueFrom } from 'rxjs';

import type {
  InvalidAllowanceEcpayDecryptedRequestDto,
  InvalidAllowanceEcpayDecryptedResponseDto,
  InvalidAllowanceEcpayEncryptedResponseDto,
} from '../dto/invalid-allowance-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
} from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayInvalidAllowanceApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/AllowanceInvalid'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/AllowanceInvalid';
};

@Injectable()
export class EcpayInvalidAllowanceService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayInvalidAllowanceApiUrl(getEcpayMode(configService));
  }

  async invalidAllowance(
    credentials: EcpayCredentials,
    dto: Omit<InvalidAllowanceEcpayDecryptedRequestDto, 'MerchantID'>,
  ): Promise<InvalidAllowanceEcpayDecryptedResponseDto> {
    const json = JSON.stringify({ ...dto, MerchantID: credentials.merchantId });
    const encrypted = encryptData(
      encodeURIComponent(json),
      credentials.hashKey,
      credentials.hashIv,
    );

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<InvalidAllowanceEcpayEncryptedResponseDto>(
        this.apiUrl,
        {
          Data: encrypted,
          MerchantID: credentials.merchantId,
          RqHeader: { Timestamp: Math.floor(Date.now() / 1000) },
        },
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );

    if (TransCode !== 1) throw new EcpayRejectedError(TransMsg);

    const parsed = JSON.parse(
      decodeUrlEncoded(
        decryptData(Data, credentials.hashKey, credentials.hashIv),
      ),
    ) as InvalidAllowanceEcpayDecryptedResponseDto;

    if (parsed.RtnCode !== 1) throw new EcpayRejectedError(parsed.RtnMsg);

    return parsed;
  }
}
