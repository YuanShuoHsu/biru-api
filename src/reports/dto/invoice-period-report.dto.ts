import { ApiProperty } from '@nestjs/swagger';

import { Matches } from 'class-validator';

import {
  INVOICE_RECONCILIATION_DIFFERENCE_KINDS,
  invoiceStatusEnum,
  type InvoiceReconciliationDifference,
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
  @ApiProperty({ description: '訂單所屬門市的代稱' }) organizationSlug: string;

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

class InvoiceReconciliationDifferenceDto implements InvoiceReconciliationDifference {
  @ApiProperty({
    enum: INVOICE_RECONCILIATION_DIFFERENCE_KINDS,
    enumName: 'InvoiceReconciliationDifferenceKind',
    description:
      'missingInEcpay：Biru 已開立，綠界清單沒有；missingInBiru：綠界有且未註銷，Biru 沒有這個號碼；amountMismatch：金額不同；statusMismatch：只有一邊作廢或註銷。同一張發票可能同時有後兩種',
  })
  kind: InvoiceReconciliationDifference['kind'];

  @ApiProperty() invoiceNumber: string;

  @ApiProperty({
    description: '訂單所屬門市的代稱；對不到訂單時為 null',
    nullable: true,
    type: String,
  })
  organizationSlug: string | null;

  @ApiProperty({
    description:
      '對應的訂單；missingInBiru 對不到訂單時為 null，這筆會列在每間使用同一個發票特店的門市',
    nullable: true,
    type: String,
  })
  orderId: string | null;

  @ApiProperty({ description: '訂單編號', nullable: true, type: String })
  confirmationNumber: string | null;

  @ApiProperty({
    description: '含稅金額；Biru 沒有這張發票時為 null',
    nullable: true,
    type: Number,
  })
  biruAmount: number | null;

  @ApiProperty({
    description: '含稅金額；綠界沒有這張發票時為 null',
    nullable: true,
    type: Number,
  })
  ecpayAmount: number | null;

  @ApiProperty({
    description: '是否已作廢；Biru 沒有這張發票時為 null',
    nullable: true,
    type: Boolean,
  })
  biruVoided: boolean | null;

  @ApiProperty({
    description: '是否已作廢或註銷；綠界沒有這張發票時為 null',
    nullable: true,
    type: Boolean,
  })
  ecpayVoided: boolean | null;
}

export class InvoiceReconciliationDto {
  @ApiProperty({
    description: '核對到哪一天（含，台灣時間）',
    format: 'date',
    type: String,
  })
  checkedThrough: string;

  @ApiProperty() checkedAt: Date;

  @ApiProperty({
    description: 'Biru 在核對範圍內開立且未作廢的張數，不扣折讓',
  })
  biruCount: number;

  @ApiProperty({ description: '同 biruCount 的含稅金額' }) biruAmount: number;

  @ApiProperty({
    description:
      '綠界在核對範圍內開立且未作廢、對得到本門市訂單的張數，不扣折讓',
  })
  ecpayCount: number;

  @ApiProperty({ description: '同 ecpayCount 的含稅金額' })
  ecpayAmount: number;

  @ApiProperty({
    description: '依發票號碼排序',
    isArray: true,
    type: InvoiceReconciliationDifferenceDto,
  })
  differences: InvoiceReconciliationDifferenceDto[];
}

export class InvoicePeriodReportStoreDto {
  @ApiProperty() name: string;

  @ApiProperty() slug: string;
}

export class InvoicePeriodReportResponseDto {
  @ApiProperty({ example: '2026-11' }) period: string;

  @ApiProperty({ description: '期間起點（含）：台灣時間首月 1 日 00:00' })
  since: Date;

  @ApiProperty({ description: '期間終點（不含）：台灣時間第三個月 1 日 00:00' })
  until: Date;

  @ApiProperty({
    description:
      '彙總了哪些門市：營業稅以統一編號申報，所以包含和這間門市同統編、且您是擁有者的門市；沒填統編時只有這間',
    isArray: true,
    type: InvoicePeriodReportStoreDto,
  })
  stores: InvoicePeriodReportStoreDto[];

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

  @ApiProperty({
    description:
      'issued 中未作廢、員工免費餐點視為銷售以門市自己為買受人的發票；計入銷售額，但扣抵聯不能申報扣抵',
    type: InvoicePeriodTotalsDto,
  })
  deemedSales: InvoicePeriodTotalsDto;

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

  @ApiProperty({
    description:
      '和綠界發票清單的核對結果，每天清晨更新本期與前一期；還沒成功核對過為 null。只核對發票，不核對折讓：綠界沒有可依日期列出折讓的 API',
    nullable: true,
    type: InvoiceReconciliationDto,
  })
  reconciliation: InvoiceReconciliationDto | null;
}
