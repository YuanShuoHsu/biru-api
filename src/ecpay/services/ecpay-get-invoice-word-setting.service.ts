import { firstValueFrom } from 'rxjs';

import {
  GetInvoiceWordSettingEcpayDecryptedResponseDto,
  GetInvoiceWordSettingEcpayEncryptedResponseDto,
  GetInvoiceWordSettingEcpayInvoiceTerm,
  GetInvoiceWordSettingEcpayUseStatus,
} from '../dto/get-invoice-word-setting-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayGetInvoiceWordSettingApiUrl = (mode: EcpayMode): string =>
  mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/GetInvoiceWordSetting'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/GetInvoiceWordSetting';

interface GetInvoiceWordSettingParams {
  invoiceTerm: GetInvoiceWordSettingEcpayInvoiceTerm;
  timestamp: number;
  rocYear: string;
}

@Injectable()
export class EcpayGetInvoiceWordSettingService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayGetInvoiceWordSettingApiUrl(
      getEcpayMode(configService),
    );
  }

  async getInvoiceWordSetting(
    credentials: EcpayCredentials,
    { rocYear, invoiceTerm, timestamp }: GetInvoiceWordSettingParams,
  ): Promise<GetInvoiceWordSettingEcpayDecryptedResponseDto> {
    const payload = {
      MerchantID: credentials.merchantId,
      InvoiceYear: rocYear,
      InvoiceTerm: invoiceTerm,
      UseStatus: GetInvoiceWordSettingEcpayUseStatus.All,
      InvoiceCategory: 1,
      InvType: '07',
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
      this.httpService.post<GetInvoiceWordSettingEcpayEncryptedResponseDto>(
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
    ) as GetInvoiceWordSettingEcpayDecryptedResponseDto;

    return parsed;
  }
}
