import { firstValueFrom } from 'rxjs';

import {
  CheckBarcodeEcpayDecryptedResponseDto,
  CheckBarcodeEcpayEncryptedResponseDto,
} from '../dto/check-barcode-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayCheckBarcodeApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/CheckBarcode'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/CheckBarcode';
};

@Injectable()
export class EcpayCheckBarcodeService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayCheckBarcodeApiUrl(getEcpayMode(configService));
  }

  async checkBarcode(
    credentials: EcpayCredentials,
    barCode: string,
  ): Promise<boolean> {
    const timestamp = Math.floor(Date.now() / 1000);

    const json = JSON.stringify({
      BarCode: barCode,
      MerchantID: credentials.merchantId,
    });
    const encoded = encodeURIComponent(json);
    const encrypted = encryptData(
      encoded,
      credentials.hashKey,
      credentials.hashIv,
    );

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<CheckBarcodeEcpayEncryptedResponseDto>(
        this.apiUrl,
        {
          Data: encrypted,
          MerchantID: credentials.merchantId,
          RqHeader: { Timestamp: timestamp },
        },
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
    const { IsExist, RtnCode, RtnMsg } = JSON.parse(
      decoded,
    ) as CheckBarcodeEcpayDecryptedResponseDto;

    if (RtnCode !== 1) throw new Error(RtnMsg);

    return IsExist === 'Y';
  }
}
