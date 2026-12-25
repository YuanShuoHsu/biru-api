import { firstValueFrom } from 'rxjs';

import {
  IssueInvoiceEcpayDecryptedRequestDto,
  IssueInvoiceEcpayDecryptedResponseDto,
  IssueInvoiceEcpayEncryptedResponseDto,
} from '../dto/issue-invoice-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export class EcpayInvoiceNotIssuedError extends Error {}

const getEcpayIssueInvoiceApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/Issue'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/Issue';
};

@Injectable()
export class EcpayIssueInvoiceService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayIssueInvoiceApiUrl(getEcpayMode(configService));
  }

  async issueInvoice(
    credentials: EcpayCredentials,
    dto: Omit<IssueInvoiceEcpayDecryptedRequestDto, 'MerchantID'>,
  ): Promise<IssueInvoiceEcpayDecryptedResponseDto> {
    const timestamp = Math.floor(Date.now() / 1000);

    const payload = {
      ...dto,
      MerchantID: credentials.merchantId,
    };

    const json = JSON.stringify(payload);
    const encoded = encodeURIComponent(json);
    const encrypted = encryptData(
      encoded,
      credentials.hashKey,
      credentials.hashIv,
    );

    const requestPayload = {
      // PlatformID: '',
      MerchantID: credentials.merchantId,
      RqHeader: {
        Timestamp: timestamp,
      },
      Data: encrypted,
    };

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<IssueInvoiceEcpayEncryptedResponseDto>(
        this.apiUrl,
        requestPayload,
        {
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    if (TransCode !== 1) throw new EcpayInvoiceNotIssuedError(TransMsg);

    const decrypted = decryptData(
      Data,
      credentials.hashKey,
      credentials.hashIv,
    );
    const decoded = decodeUrlEncoded(decrypted);
    const parsed = JSON.parse(decoded) as IssueInvoiceEcpayDecryptedResponseDto;

    return parsed;
  }
}
