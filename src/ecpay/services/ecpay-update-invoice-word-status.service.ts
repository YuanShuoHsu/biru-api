import { firstValueFrom } from 'rxjs';

import {
  UpdateInvoiceWordStatusEcpayDecryptedResponseDto,
  UpdateInvoiceWordStatusEcpayEncryptedResponseDto,
} from '../dto/update-invoice-word-status-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayUpdateInvoiceWordStatusApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/UpdateInvoiceWordStatus'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/UpdateInvoiceWordStatus';
};

@Injectable()
export class EcpayUpdateInvoiceWordStatusService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayUpdateInvoiceWordStatusApiUrl(
      getEcpayMode(configService),
    );
  }

  async updateInvoiceWordStatus(
    credentials: EcpayCredentials,
    trackId: string,
  ): Promise<UpdateInvoiceWordStatusEcpayDecryptedResponseDto> {
    const timestamp = Math.floor(Date.now() / 1000);

    const payload = {
      MerchantID: credentials.merchantId,
      TrackID: trackId,
      InvoiceStatus: 2,
    };

    const json = JSON.stringify(payload);
    const encoded = encodeURIComponent(json);
    const encrypted = encryptData(
      encoded,
      credentials.hashKey,
      credentials.hashIv,
    );

    const requestBody = {
      MerchantID: credentials.merchantId,
      RqHeader: {
        Timestamp: timestamp,
      },
      Data: encrypted,
    };

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<UpdateInvoiceWordStatusEcpayEncryptedResponseDto>(
        this.apiUrl,
        requestBody,
        {
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    if (TransCode !== 1) throw new Error(TransMsg);

    const decrypted = decryptData(
      Data,
      credentials.hashKey,
      credentials.hashIv,
    );
    const decoded = decodeUrlEncoded(decrypted);
    const parsed = JSON.parse(
      decoded,
    ) as UpdateInvoiceWordStatusEcpayDecryptedResponseDto;

    return parsed;
  }
}
