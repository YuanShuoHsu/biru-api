import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsRFC3339,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { trim } from '../../common/utils/trim.js';
import {
  supplierPaymentMethodEnum,
  type SupplierPaymentMethod,
} from '../../db/schema/inventory.js';
import { INVOICE_PERIOD_PATTERN } from '../../reports/dto/invoice-period-report.dto.js';

export const SUPPLIER_BILL_STATUSES = ['unpaid', 'overdue', 'paid'] as const;
export type SupplierBillStatus = (typeof SUPPLIER_BILL_STATUSES)[number];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_PATTERN = /^\d{1,8}(\.\d{1,2})?$/;
const POSITIVE_MONEY_PATTERN = /^(?=.*[1-9])\d{1,8}(\.\d{1,2})?$/;

export const SUPPLIER_BILL_STRING_FILTER_FIELDS = [
  'supplierName',
  'invoiceNumber',
  'filingPeriod',
  'note',
] as const;
export const SUPPLIER_BILL_NUMBER_FILTER_FIELDS = [
  'untaxedAmount',
  'taxAmount',
  'totalAmount',
] as const;
export const SUPPLIER_BILL_PLAIN_DATE_FILTER_FIELDS = [
  'invoiceDate',
  'dueOn',
  'paidOn',
] as const;
export const SUPPLIER_BILL_DATE_FILTER_FIELDS = ['createdAt'] as const;
export const SUPPLIER_BILL_ENUM_FILTER_FIELDS = [
  'status',
  'paymentMethod',
] as const;
export const SUPPLIER_BILL_BOOLEAN_FILTER_FIELDS = [
  'invoiceMissing',
  'inputTaxDeductible',
] as const;
const SUPPLIER_BILL_ALL_FILTER_FIELDS = [
  ...SUPPLIER_BILL_STRING_FILTER_FIELDS,
  ...SUPPLIER_BILL_NUMBER_FILTER_FIELDS,
  ...SUPPLIER_BILL_PLAIN_DATE_FILTER_FIELDS,
  ...SUPPLIER_BILL_DATE_FILTER_FIELDS,
  ...SUPPLIER_BILL_ENUM_FILTER_FIELDS,
  ...SUPPLIER_BILL_BOOLEAN_FILTER_FIELDS,
] as const;

type SupplierBillFilterField = (typeof SUPPLIER_BILL_ALL_FILTER_FIELDS)[number];

export class CreateSupplierBillDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  supplierId: string;

  @ApiProperty({
    type: [String],
    description:
      '這張帳單包含的進貨單，須是同一家供應商且還沒屬於其他帳單；沒有對應的進貨單時為空陣列',
  })
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  receiptIds: string[];

  @ApiPropertyOptional({
    description: '統一發票號碼；還沒收到發票時為 null',
    example: 'AB12345678',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}\d{8}$/)
  invoiceNumber?: string | null;

  @ApiPropertyOptional({
    description: '發票日期，與發票號碼一起填',
    format: 'date',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  invoiceDate?: string | null;

  @ApiPropertyOptional({
    description:
      '實際申報的期別（該期第一個月，單數月）；省略時為發票日期所在的期別',
    example: '2026-11',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(INVOICE_PERIOD_PATTERN)
  filingPeriod?: string | null;

  @ApiPropertyOptional({
    default: false,
    description: '發票載有本店的統一編號，進項稅額可以扣抵；須有發票號碼',
  })
  @IsOptional()
  @IsBoolean()
  inputTaxDeductible?: boolean;

  @ApiProperty({ description: '稅額，沒有時填 0', example: '500' })
  @Matches(MONEY_PATTERN)
  @IsNumberString()
  taxAmount: string;

  @ApiProperty({
    description: '含稅金額；未稅金額由它減去稅額得出',
    example: '10500',
  })
  @Matches(POSITIVE_MONEY_PATTERN)
  @IsNumberString()
  totalAmount: string;

  @ApiPropertyOptional({
    description:
      '付款期限；省略時依供應商的付款條件，從最後一次到貨日（沒有進貨單則為發票日期）推算',
    format: 'date',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  dueOn?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;
}

export class UpdateSupplierBillDto extends OmitType(CreateSupplierBillDto, [
  'supplierId',
] as const) {
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      '畫面讀到的 updatedAt；帳單之後被改過就回 409 supplierBillModified',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsRFC3339()
  @IsISO8601({ strict: true })
  expectedUpdatedAt?: string;
}

export class PaySupplierBillDto {
  @ApiProperty({ format: 'date' })
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  paidOn: string;

  @ApiProperty({
    enum: supplierPaymentMethodEnum.enumValues,
    enumName: 'SupplierPaymentMethod',
  })
  @IsIn(supplierPaymentMethodEnum.enumValues)
  paymentMethod: SupplierPaymentMethod;
}

export class SupplierBillQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: SUPPLIER_BILL_ALL_FILTER_FIELDS,
    enumName: 'SupplierBillFilterField',
  })
  @IsOptional()
  @IsIn(SUPPLIER_BILL_ALL_FILTER_FIELDS)
  filterField?: SupplierBillFilterField;

  @ApiPropertyOptional({
    enum: SUPPLIER_BILL_ALL_FILTER_FIELDS,
    enumName: 'SupplierBillSortField',
    description: '省略時未付款的在前，再依付款期限由近到遠',
  })
  @IsOptional()
  @IsIn(SUPPLIER_BILL_ALL_FILTER_FIELDS)
  sortBy?: SupplierBillFilterField;
}

export class SupplierBillSuggestionQueryDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  supplierId: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @Transform(({ value }: { value: string | string[] }) =>
    Array.isArray(value) ? value : [value],
  )
  @ArrayMaxSize(200)
  @IsString({ each: true })
  receiptIds?: string[];

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  invoiceDate?: string;
}

export class SupplierBillSuggestionDto {
  @ApiProperty({
    description:
      '所選進貨單依進價推算的合計，只供比對；沒有進貨單或有未定價的品項時為 null',
    nullable: true,
    type: String,
  })
  receiptsTotalCost: string | null;

  @ApiProperty({
    description: '依付款條件推算的付款期限；供應商沒設定付款條件時為 null',
    format: 'date',
    nullable: true,
    type: String,
  })
  dueOn: string | null;

  @ApiProperty({
    description: '門市已登記統一編號，新帳單預設為可扣抵',
  })
  inputTaxDeductible: boolean;
}

export class SupplierBillSummaryDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() supplierId: string;
  @ApiProperty() supplierName: string;
  @ApiProperty({ nullable: true, type: String }) invoiceNumber: string | null;
  @ApiProperty({ format: 'date', nullable: true, type: String })
  invoiceDate: string | null;
  @ApiProperty({
    description: '實際申報的期別（該期第一個月）',
    nullable: true,
    type: String,
  })
  filingPeriod: string | null;
  @ApiProperty() inputTaxDeductible: boolean;
  @ApiProperty({ description: '供應商會開統一發票，但這張帳單還沒登記發票' })
  invoiceMissing: boolean;
  @ApiProperty() untaxedAmount: string;
  @ApiProperty() taxAmount: string;
  @ApiProperty() totalAmount: string;
  @ApiProperty() priceCurrency: string;
  @ApiProperty({ format: 'date' }) dueOn: string;
  @ApiProperty({ format: 'date', nullable: true, type: String })
  paidOn: string | null;
  @ApiProperty({
    enum: supplierPaymentMethodEnum.enumValues,
    enumName: 'SupplierPaymentMethod',
    nullable: true,
  })
  paymentMethod: SupplierPaymentMethod | null;
  @ApiProperty({
    enum: SUPPLIER_BILL_STATUSES,
    enumName: 'SupplierBillStatus',
  })
  status: SupplierBillStatus;
  @ApiProperty() receiptCount: number;
  @ApiProperty({
    description:
      '所屬進貨單依進價推算的合計；沒有進貨單或有未定價的品項時為 null',
    nullable: true,
    type: String,
  })
  receiptsTotalCost: string | null;
  @ApiProperty({
    description: '含稅金額與進貨單推算的合計相差超過 1 元',
  })
  amountDiffers: boolean;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ nullable: true, type: String }) createdBy: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByName: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByEmail: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

class SupplierBillReceiptDto {
  @ApiProperty() id: string;
  @ApiProperty() receivedAt: Date;
  @ApiProperty({ nullable: true, type: String }) totalCost: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
}

export class SupplierBillResponseDto extends SupplierBillSummaryDto {
  @ApiProperty({ type: [SupplierBillReceiptDto] })
  receipts: SupplierBillReceiptDto[];
}

export class SupplierBillListResponseDto {
  @ApiProperty({ type: [SupplierBillSummaryDto] })
  data: SupplierBillSummaryDto[];
  @ApiProperty() total: number;
}

export class SupplierPayableDto {
  @ApiProperty() supplierId: string;
  @ApiProperty() supplierName: string;
  @ApiProperty({ description: '未付款帳單的含稅合計' }) unpaidAmount: number;
  @ApiProperty() unpaidCount: number;
  @ApiProperty({
    description: '未付款帳單中最早的付款期限',
    format: 'date',
    nullable: true,
    type: String,
  })
  nextDueOn: string | null;
  @ApiProperty() overdueAmount: number;
  @ApiProperty() overdueCount: number;
  @ApiProperty({ description: '還沒登記帳單的進貨單張數' })
  unbilledReceiptCount: number;
  @ApiProperty({
    description:
      '還沒登記帳單的進貨單依進價推算的合計，不含在未付金額內；有未定價的品項時為 null',
    nullable: true,
    type: Number,
  })
  unbilledCost: number | null;
}

export class SupplierPayablesResponseDto {
  @ApiProperty() priceCurrency: string;
  @ApiProperty() unpaidAmount: number;
  @ApiProperty() overdueAmount: number;
  @ApiProperty({
    description: '有未付款帳單或未登記進貨單的供應商，付款期限最近的在前',
    type: [SupplierPayableDto],
  })
  suppliers: SupplierPayableDto[];
}
