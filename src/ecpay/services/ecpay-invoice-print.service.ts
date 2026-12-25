import { firstValueFrom } from 'rxjs';

import {
  InvoicePrintEcpayDecryptedResponseDto,
  InvoicePrintEcpayEncryptedResponseDto,
  InvoicePrintEcpayPrintStyle,
  InvoicePrintEcpayShowingDetail,
} from '../dto/invoice-print-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import { decodeUrlEncoded, decryptData, encryptData } from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayInvoicePrintApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/InvoicePrint'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/InvoicePrint';
};

@Injectable()
export class EcpayInvoicePrintService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayInvoicePrintApiUrl(getEcpayMode(configService));
  }

  /** 回傳的列印網址自呼叫起僅 1 小時內有效，不可存起來重用 */
  async getPrintUrl(
    credentials: EcpayCredentials,
    invoiceNumber: string,
    invoiceDate: Date,
    isReprint: boolean,
  ): Promise<string> {
    const timestamp = Math.floor(Date.now() / 1000);

    const json = JSON.stringify({
      InvoiceDate: formatInvoiceDate(invoiceDate),
      InvoiceNo: invoiceNumber,
      // 只有無「補印」字樣的證明聯能對獎，重複印出正本要由營業人賠付重複中獎金額
      IsReprintInvoice: isReprint ? 'Y' : undefined,
      // 熱感應紙是顧客唯一拿得到的紙本，不顯示明細就無從核對品項；帶統編時綠界一律顯示，此值不生效
      IsShowingDetail: InvoicePrintEcpayShowingDetail.Show,
      MerchantID: credentials.merchantId,
      PrintStyle: InvoicePrintEcpayPrintStyle.ThermalPaper,
    });
    const encrypted = encryptData(
      encodeURIComponent(json),
      credentials.hashKey,
      credentials.hashIv,
    );

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<InvoicePrintEcpayEncryptedResponseDto>(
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
    const { InvoiceHtml, RtnCode, RtnMsg } = JSON.parse(
      decoded,
    ) as InvoicePrintEcpayDecryptedResponseDto;

    if (RtnCode !== 1) throw new Error(RtnMsg);

    return InvoiceHtml;
  }

  async getPrintHtml(printUrl: string): Promise<string> {
    const { data } = await firstValueFrom(
      this.httpService.get<string>(printUrl, { responseType: 'text' }),
    );

    const { origin } = new URL(printUrl);

    return data.replace(
      /<head[^>]*>/i,
      (head) => `${head}<base href="${origin}/" />`,
    );
  }
}

const formatInvoiceDate = (invoiceDate: Date): string =>
  new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Asia/Taipei',
    year: 'numeric',
  }).format(invoiceDate);
