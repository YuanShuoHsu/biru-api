import { ApiProperty } from '@nestjs/swagger';

import { InvoicePeriodReportStoreDto } from './invoice-period-report.dto.js';

class InputInvoiceTotalsDto {
  @ApiProperty() count: number;
  @ApiProperty({ description: '未稅金額' }) untaxedAmount: number;
  @ApiProperty() taxAmount: number;
  @ApiProperty({ description: '含稅金額' }) totalAmount: number;
}

class InputInvoiceDto {
  @ApiProperty({ description: '供應商帳單 id' }) id: string;
  @ApiProperty({ description: '帳單所屬門市的代稱' }) organizationSlug: string;
  @ApiProperty() organizationName: string;
  @ApiProperty() invoiceNumber: string;
  @ApiProperty({ format: 'date' }) invoiceDate: string;
  @ApiProperty() supplierName: string;
  @ApiProperty({
    description: '供應商的統一編號',
    nullable: true,
    type: String,
  })
  supplierTaxId: string | null;
  @ApiProperty() untaxedAmount: number;
  @ApiProperty() taxAmount: number;
  @ApiProperty() totalAmount: number;
  @ApiProperty() inputTaxDeductible: boolean;
}

class MissingInputInvoiceDto {
  @ApiProperty({ description: '進貨單 id' }) receiptId: string;
  @ApiProperty({ description: '進貨單所屬門市的代稱' })
  organizationSlug: string;
  @ApiProperty() organizationName: string;
  @ApiProperty() receivedAt: Date;
  @ApiProperty() supplierName: string;
  @ApiProperty({
    description: '依進價推算的合計；有未定價的品項時為 null',
    nullable: true,
    type: Number,
  })
  totalCost: number | null;
}

export class InputInvoiceReportResponseDto {
  @ApiProperty() period: string;
  @ApiProperty({
    description: '納入彙總的門市，與發票期別報表相同',
    type: [InvoicePeriodReportStoreDto],
  })
  stores: InvoicePeriodReportStoreDto[];
  @ApiProperty({ description: '在這一期申報的全部進項發票' })
  totals: InputInvoiceTotalsDto;
  @ApiProperty({ description: '其中載有門市統一編號、可以扣抵的發票' })
  deductible: InputInvoiceTotalsDto;
  @ApiProperty({ type: [InputInvoiceDto] }) rows: InputInvoiceDto[];
  @ApiProperty({
    description: '期末前到貨、供應商會開統一發票，但至今還沒登記發票的進貨單',
    type: [MissingInputInvoiceDto],
  })
  missing: MissingInputInvoiceDto[];
}
