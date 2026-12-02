import { ApiProperty } from '@nestjs/swagger';

import { Matches } from 'class-validator';

import {
  invoiceStatusEnum,
  type InvoiceStatus,
} from '../../db/schema/invoices.js';

export const INVOICE_PERIOD_PATTERN = /^20\d{2}-(0[13579]|11)$/;

export class InvoicePeriodReportQueryDto {
  @ApiProperty({
    description: '期別的第一個月（台灣時間），必須是單數月',
    example: '2026-11',
  })
  @Matches(INVOICE_PERIOD_PATTERN)
  period: string;
}

export const INVOICE_ANOMALY_KINDS = [
  'notIssued',
  'refundInvoiceFailed',
] as const;
export type InvoiceAnomalyKind = (typeof INVOICE_ANOMALY_KINDS)[number];

export class InvoicePeriodAmountDto {
  @ApiProperty({ description: '含稅金額' }) amount: number;

  @ApiProperty({
    description:
      '依含稅金額推算的稅額：每張含稅金額 − round(含稅金額 ÷ 1.05)；B2C 申報是整期合計後拆稅（營業稅法施行細則第 32-1 條），可能差幾元',
  })
  tax: number;
}

export class InvoicePeriodTotalsDto extends InvoicePeriodAmountDto {
  @ApiProperty() count: number;
}

export class InvoiceAnomalyDto {
  @ApiProperty() orderId: string;

  @ApiProperty() orderNumber: string;

  @ApiProperty() total: number;

  @ApiProperty({
    description: '計入營收的時間：付款時間，沒有時為下單時間',
  })
  countedAt: Date;

  @ApiProperty({
    enum: INVOICE_ANOMALY_KINDS,
    enumName: 'InvoiceAnomalyKind',
    description:
      'notIssued：期內計入營收且未退貨，但沒有已開立的發票；refundInvoiceFailed：期內退款的作廢或折讓失敗，或綠界已處理但本機未寫入',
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
    description: '期內開立的發票，含之後作廢的',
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
    description: '開立 − 作廢 − 折讓',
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
