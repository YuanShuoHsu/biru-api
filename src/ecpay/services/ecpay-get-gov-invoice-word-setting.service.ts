import { firstValueFrom } from 'rxjs';

import {
  GetGovInvoiceWordSettingEcpayDecryptedResponseDto,
  GetGovInvoiceWordSettingEcpayEncryptedResponseDto,
} from '../dto/get-gov-invoice-word-setting-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayGetGovInvoiceWordSettingApiUrl = (mode: EcpayMode): string =>
  mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/GetGovInvoiceWordSetting'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/GetGovInvoiceWordSetting';

interface GetGovInvoiceWordSettingParams {
  rocYear: string;
  timestamp: number;
}

@Injectable()
export class EcpayGetGovInvoiceWordSettingService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayGetGovInvoiceWordSettingApiUrl(
      getEcpayMode(configService),
    );
  }

  async getGovInvoiceWordSetting(
    credentials: EcpayCredentials,
    { rocYear, timestamp }: GetGovInvoiceWordSettingParams,
  ): Promise<GetGovInvoiceWordSettingEcpayDecryptedResponseDto> {
    const payload = {
      MerchantID: credentials.merchantId,
      InvoiceYear: rocYear,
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
      this.httpService.post<GetGovInvoiceWordSettingEcpayEncryptedResponseDto>(
        this.apiUrl,
        requestPayload,
        { headers: { 'Content-Type': 'application/json' } },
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
    ) as GetGovInvoiceWordSettingEcpayDecryptedResponseDto;

    return parsed;
  }
}
