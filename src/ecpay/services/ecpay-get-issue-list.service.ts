// https://developers.ecpay.com.tw/17229/

import { firstValueFrom } from 'rxjs';

import type {
  GetIssueListEcpayDecryptedResponseDto,
  GetIssueListEcpayEncryptedResponseDto,
  GetIssueListEcpayInvoice,
} from '../dto/get-issue-list-ecpay.dto.js';

import { getEcpayMode } from '../ecpay.config.js';

import { EcpayMode } from '../types/ecpay.types.js';

import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
  QUERY_INTERVAL_MS,
  sleep,
} from '../utils/ecpay.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayGetIssueListApiUrl = (mode: EcpayMode): string => {
  return mode === 'Test'
    ? 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/GetIssueList'
    : 'https://einvoice.ecpay.com.tw/B2CInvoice/GetIssueList';
};

const PAGE_SIZE = 200;

@Injectable()
export class EcpayGetIssueListService {
  private readonly apiUrl: string;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = getEcpayGetIssueListApiUrl(getEcpayMode(configService));
  }

  async listIssued(
    credentials: EcpayCredentials,
    beginDate: string,
    endDate: string,
  ): Promise<GetIssueListEcpayInvoice[]> {
    const invoices = new Map<string, GetIssueListEcpayInvoice>();
    let total: number | undefined;

    for (let showingPage = 1; ; showingPage += 1) {
      if (showingPage > 1) await sleep(QUERY_INTERVAL_MS);

      const page = await this.getPage(
        credentials,
        beginDate,
        endDate,
        showingPage,
      );
      const collected = invoices.size;
      for (const row of page.InvoiceData ?? [])
        invoices.set(
          `${row.IIS_Number}/${row.IIS_Relate_Number}/${row.IIS_Create_Date}`,
          row,
        );

      // 清單由新到舊：翻頁途中新開立的發票只會讓後面的頁重複，所以去重後和第一頁的總數比
      total ??= page.TotalCount;
      if (invoices.size === total) return [...invoices.values()];
      if (invoices.size === collected || invoices.size > total)
        throw new Error(
          `綠界發票清單 ${beginDate}～${endDate} 應有 ${total} 張，取得 ${invoices.size} 張`,
        );
    }
  }

  private async getPage(
    credentials: EcpayCredentials,
    beginDate: string,
    endDate: string,
    showingPage: number,
  ): Promise<GetIssueListEcpayDecryptedResponseDto> {
    const json = JSON.stringify({
      BeginDate: beginDate,
      DataType: 1,
      EndDate: endDate,
      MerchantID: credentials.merchantId,
      NumPerPage: PAGE_SIZE,
      ShowingPage: showingPage,
    });
    const encrypted = encryptData(
      encodeURIComponent(json),
      credentials.hashKey,
      credentials.hashIv,
    );

    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<GetIssueListEcpayEncryptedResponseDto>(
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

    // 文件的參數表寫 Data 未加密、說明又寫要解密；測試環境實際回傳未加密的物件
    const parsed =
      typeof Data === 'string'
        ? (JSON.parse(
            decodeUrlEncoded(
              decryptData(Data, credentials.hashKey, credentials.hashIv),
            ),
          ) as GetIssueListEcpayDecryptedResponseDto)
        : Data;

    if (parsed.RtnCode !== 1) throw new EcpayRejectedError(parsed.RtnMsg);

    return parsed;
  }
}
