import { ApiProperty } from '@nestjs/swagger';

import { Matches } from 'class-validator';

import {
  invoiceStatusEnum,
  type InvoiceStatus,
} from '../../db/schema/invoices.js';

const INVOICE_PERIOD_PATTERN = /^20\d{2}-(0[13579]|11)$/;

export class InvoicePeriodReportQueryDto {
  @ApiProperty({
    description: '期別的第一個月（台灣時間），必須是單數月',
    example: '2026-11',
  })
  @Matches(INVOICE_PERIOD_PATTERN)
  period: string;
}

const INVOICE_ANOMALY_KINDS = ['notIssued', 'refundInvoiceFailed'] as const;
type InvoiceAnomalyKind = (typeof INVOICE_ANOMALY_KINDS)[number];

class InvoicePeriodAmountDto {
  @ApiProperty({ description: '含稅金額' }) amount: number;

  @ApiProperty({
    description:
      '依含稅金額推算的稅額：開給非營業人的發票與折讓整期合計後拆稅（營業稅法施行細則第 32-1 條），打統一編號的逐張拆稅後加總',
  })
  tax: number;
}

export class InvoicePeriodTotalsDto extends InvoicePeriodAmountDto {
  @ApiProperty() count: number;
}

export class InvoiceAnomalyDto {
  @ApiProperty() orderId: string;

  @ApiProperty({ description: '訂單編號', nullable: true, type: String })
  confirmationNumber: string | null;

  @ApiProperty({ description: '取餐號碼，每天從 1 重編' }) orderNumber: string;

  @ApiProperty() total: number;

  @ApiProperty({
    description: '計入營收的時間：付款時間，沒有時為下單時間',
  })
  countedAt: Date;

  @ApiProperty({
    enum: INVOICE_ANOMALY_KINDS,
    enumName: 'InvoiceAnomalyKind',
    description:
      'notIssued：期內計入營收且未退貨，但沒有已開立的發票；refundInvoiceFailed：期末前建立、至今仍未處理好的退款發票作廢或折讓（失敗，或綠界已處理但本機未寫入）',
  })
  kind: InvoiceAnomalyKind;

  @ApiProperty({
    enum: invoiceStatusEnum.enumValues,
    enumName: 'InvoiceStatus',
    nullable: true,
    description: '訂單最新一張發票的狀態；沒有發票時為 null',
  })
  invoiceStatus: InvoiceStatus | null;

  @ApiProperty({
    description: '退款 id；notIssued 為 null',
    nullable: true,
    type: String,
  })
  refundId: string | null;

  @ApiProperty({
    description: '退款的發票處理錯誤；notIssued 為 null',
    nullable: true,
    type: String,
  })
  error: string | null;
}

export class InvoicePeriodReportResponseDto {
  @ApiProperty({ example: '2026-11' }) period: string;

  @ApiProperty({ description: '期間起點（含）：台灣時間首月 1 日 00:00' })
  since: Date;

  @ApiProperty({ description: '期間終點（不含）：台灣時間第三個月 1 日 00:00' })
  until: Date;

  @ApiProperty({
    description: '期內開立的發票，含之後作廢的；申報的稅額看 net',
    type: InvoicePeriodTotalsDto,
  })
  issued: InvoicePeriodTotalsDto;

  @ApiProperty({
    description: '期內開立的發票中已作廢的',
    type: InvoicePeriodTotalsDto,
  })
  voided: InvoicePeriodTotalsDto;

  @ApiProperty({ description: '期內開立的折讓', type: InvoicePeriodTotalsDto })
  allowances: InvoicePeriodTotalsDto;

  @ApiProperty({
    description:
      '開立 − 作廢 − 折讓；非營業人發票的稅額以未作廢的總額合計拆稅，所以可能與三者稅額相減差 1 元',
    type: InvoicePeriodAmountDto,
  })
  net: InvoicePeriodAmountDto;

  @ApiProperty({
    description: '依計入營收的時間排序',
    isArray: true,
    type: InvoiceAnomalyDto,
  })
  anomalies: InvoiceAnomalyDto[];
}
