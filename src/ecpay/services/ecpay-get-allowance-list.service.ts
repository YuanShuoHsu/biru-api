// https://developers.ecpay.com.tw/7928/

import { firstValueFrom } from 'rxjs';

import type {
  GetAllowanceListEcpayAllowance,
  GetAllowanceListEcpayDecryptedResponseDto,
  GetAllowanceListEcpayEncryptedResponseDto,
} from '../dto/get-allowance-list-ecpay.dto.js';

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

const getEcpayGetAllowanceListApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/GetAllowanceList'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/GetAllowanceList';
};

const SEARCH_BY_INVOICE = '1';

@Injectable()
export class EcpayGetAllowanceListService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayGetAllowanceListApiUrl(getEcpayMode(configService));
  }

  async listByInvoice(
    credentials: EcpayCredentials,
    {
      invoiceDate,
      invoiceNumber,
    }: Record<'invoiceDate' | 'invoiceNumber', string>,
  ): Promise<GetAllowanceListEcpayAllowance[]> {
    const json = JSON.stringify({
      Date: invoiceDate,
      InvoiceNo: invoiceNumber,
      MerchantID: credentials.merchantId,
      SearchType: SEARCH_BY_INVOICE,
    });
    const encrypted = encryptData(
      encodeURIComponent(json),
      credentials.hashKey,
      credentials.hashIv,
    );

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<GetAllowanceListEcpayEncryptedResponseDto>(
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
    ) as GetAllowanceListEcpayDecryptedResponseDto;

    if (parsed.RtnCode !== 1) throw new EcpayRejectedError(parsed.RtnMsg);

    return parsed.AllowanceInfo ?? [];
  }
}
