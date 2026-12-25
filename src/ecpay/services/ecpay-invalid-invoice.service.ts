import { firstValueFrom } from 'rxjs';

import type {
  InvalidInvoiceEcpayDecryptedRequestDto,
  InvalidInvoiceEcpayDecryptedResponseDto,
  InvalidInvoiceEcpayEncryptedResponseDto,
} from '../dto/invalid-invoice-ecpay.dto.js';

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

const getEcpayInvalidInvoiceApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/Invalid'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/Invalid';
};

@Injectable()
export class EcpayInvalidInvoiceService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayInvalidInvoiceApiUrl(getEcpayMode(configService));
  }

  async invalidInvoice(
    credentials: EcpayCredentials,
    dto: Omit<InvalidInvoiceEcpayDecryptedRequestDto, 'MerchantID'>,
  ): Promise<InvalidInvoiceEcpayDecryptedResponseDto> {
    const json = JSON.stringify({ ...dto, MerchantID: credentials.merchantId });
    const encrypted = encryptData(
      encodeURIComponent(json),
      credentials.hashKey,
      credentials.hashIv,
    );

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<InvalidInvoiceEcpayEncryptedResponseDto>(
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
    ) as InvalidInvoiceEcpayDecryptedResponseDto;

    if (parsed.RtnCode !== 1) throw new EcpayRejectedError(parsed.RtnMsg);

    return parsed;
  }
}
