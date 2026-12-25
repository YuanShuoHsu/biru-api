import { firstValueFrom } from 'rxjs';

import {
  AddInvoiceWordSettingEcpayDecryptedResponseDto,
  AddInvoiceWordSettingEcpayEncryptedResponseDto,
} from '../dto/add-invoice-word-setting-ecpay.dto.js';
import { GetGovInvoiceWordSettingEcpayDecryptedResponseDto } from '../dto/get-gov-invoice-word-setting-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayAddInvoiceWordSettingApiUrl = (mode: EcpayMode): string =>
  mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/AddInvoiceWordSetting'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/AddInvoiceWordSetting';

interface AddInvoiceWordSettingParams {
  invoiceInfo: GetGovInvoiceWordSettingEcpayDecryptedResponseDto['InvoiceInfo'][0];
  rocYear: string;
  timestamp: number;
}

@Injectable()
export class EcpayAddInvoiceWordSettingService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayAddInvoiceWordSettingApiUrl(
      getEcpayMode(configService),
    );
  }

  async addInvoiceWordSetting(
    credentials: EcpayCredentials,
    { invoiceInfo, rocYear, timestamp }: AddInvoiceWordSettingParams,
  ): Promise<AddInvoiceWordSettingEcpayDecryptedResponseDto> {
    const payload = {
      MerchantID: credentials.merchantId,
      InvoiceTerm: invoiceInfo.InvoiceTerm,
      InvoiceYear: rocYear,
      InvType: invoiceInfo.InvType,
      InvoiceCategory: '1',
      ProductServiceId: '',
      InvoiceHeader: invoiceInfo.InvoiceHeader,
      InvoiceStart: invoiceInfo.InvoiceStart,
      InvoiceEnd: invoiceInfo.InvoiceEnd,
    };

    const json = JSON.stringify(payload);
    const encoded = encodeURIComponent(json);
    const encrypted = encryptData(
      encoded,
      credentials.hashKey,
      credentials.hashIv,
    );

    const requestPayload = {
      // PlatformID:'',
      MerchantID: credentials.merchantId,
      RqHeader: {
        Timestamp: timestamp,
      },
      Data: encrypted,
    };

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<AddInvoiceWordSettingEcpayEncryptedResponseDto>(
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
    ) as AddInvoiceWordSettingEcpayDecryptedResponseDto;

    return parsed;
  }
}
