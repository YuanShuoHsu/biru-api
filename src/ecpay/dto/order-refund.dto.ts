import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  refundReasonCodeEnum,
  refundStatusEnum,
  type RefundChannel,
  type RefundInvoiceAction,
  type RefundReasonCode,
  type RefundScope,
  type RefundStatus,
} from '../../db/schema/refunds.js';

const STAFF_REFUND_REASON_CODES = refundReasonCodeEnum.enumValues.filter(
  (code) => code !== 'customerSelfCancelled' && code !== 'storeClosed',
);

class RefundItemInputDto {
  @ApiProperty({ description: '訂單品項 ID' })
  @IsDefined()
  @IsString()
  orderItemId: string;

  @ApiProperty({ description: '退款數量', example: 1, minimum: 1 })
  @IsDefined()
  @IsInt()
  @Min(1)
  quantity: number;
}

class RefundItemSnapshotDto {
  @ApiProperty({ description: '訂單品項 ID' })
  orderItemId: string;

  @ApiProperty({ description: '品項名稱' })
  menuItemName: string;

  @ApiProperty({ description: '退款數量' })
  quantity: number;

  @ApiProperty({ description: '單價' })
  unitPrice: string;

  @ApiProperty({ description: '此品項的退款金額' })
  amount: string;
}

export class PreviewOrderRefundDto {
  @ApiPropertyOptional({
    description:
      '退款品項與數量；省略代表整單全額退款。金額由後端依原單價計算，不接受自訂金額，否則湊不出合法的發票折讓明細',
    type: [RefundItemInputDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => RefundItemInputDto)
  items?: RefundItemInputDto[];
}

export class CreateOrderRefundDto extends PreviewOrderRefundDto {
  @ApiProperty({
    description: '退款原因分類，用於統計出錯比例',
    enum: STAFF_REFUND_REASON_CODES,
    enumName: 'StaffRefundReasonCode',
  })
  @IsDefined()
  @IsIn(STAFF_REFUND_REASON_CODES)
  reasonCode: RefundReasonCode;

  @ApiPropertyOptional({
    description:
      '退款說明，會作為發票作廢／折讓原因送至綠界；原因分類為 other 時必填',
    maxLength: 50,
  })
  @ValidateIf(
    (dto: CreateOrderRefundDto) =>
      dto.reasonCode === 'other' || dto.reason !== undefined,
  )
  @IsString()
  @Length(1, 50)
  reason?: string;
}

export class OrderRefundDto {
  @ApiProperty({ description: '退款 ID' })
  id: string;

  @ApiProperty({ description: '退款金額' })
  amount: string;

  @ApiProperty({
    description: 'full：整單退款；partial：部分品項退款',
    enum: ['full', 'partial'],
  })
  scope: RefundScope;

  @ApiProperty({
    description:
      'ecpay：已透過綠界退刷；manual：綠界不支援此付款方式的退款 API，需門市自行退款，系統僅登錄',
    enum: ['ecpay', 'manual'],
    enumName: 'RefundChannel',
  })
  channel: RefundChannel;

  @ApiProperty({
    description: '此次退款的品項與數量',
    nullable: true,
    type: [RefundItemSnapshotDto],
  })
  items: RefundItemSnapshotDto[] | null;

  @ApiProperty({
    description:
      'pending：錢動了沒尚未確認，等待與綠界對帳；refunded：款項已退，後續處理未完成；settling：後續處理進行中；settled：發票、貓罐頭、優惠券與訂單狀態都已處理完',
    enum: refundStatusEnum.enumValues,
    enumName: 'RefundStatus',
  })
  status: RefundStatus;

  @ApiProperty({
    description:
      'null：發票尚未處理；none：無發票需處理；voided：發票已作廢；allowance：已開立折讓；failed：錢已退但發票處理失敗',
    enum: ['none', 'voided', 'allowance', 'failed'],
    enumName: 'RefundInvoiceAction',
    nullable: true,
  })
  invoiceAction: RefundInvoiceAction | null;

  @ApiProperty({ description: '發票處理失敗的原因', nullable: true })
  invoiceError: string | null;

  @ApiProperty({
    description:
      '系統下次自動重新處理發票的時間；null 代表不會再自動處理，有 invoiceError 時要由店員確認後按重試',
    nullable: true,
  })
  invoiceRetryAt: Date | null;

  @ApiProperty({ description: '綠界折讓單號', nullable: true })
  allowanceNo: string | null;

  @ApiProperty({
    description: '退款原因分類；導入分類前的舊紀錄為 null',
    enum: refundReasonCodeEnum.enumValues,
    enumName: 'RefundReasonCode',
    nullable: true,
  })
  reasonCode: RefundReasonCode | null;

  @ApiProperty({
    description: '操作人員姓名；系統自動處理或帳號已刪除時為 null',
    nullable: true,
  })
  operatorName: string | null;

  @ApiProperty({
    description: '操作人員 email；與 operatorName 同時為 null',
    nullable: true,
  })
  operatorEmail: string | null;

  @ApiProperty({
    description: '經手人帳號已刪除（姓名與 email 因此為 null）',
  })
  operatorDeleted: boolean;

  @ApiProperty({ description: '退款說明', nullable: true })
  reason: string | null;

  @ApiProperty({ description: '建立時間' })
  createdAt: Date;
}

export class OrderRefundPreviewDto {
  @ApiProperty({ description: '此次會退給顧客的金額' })
  amount: number;

  @ApiProperty({ description: '此次退款分攤掉的折扣金額' })
  allocatedDiscount: number;

  @ApiProperty({ description: '這次退完後整張訂單是否已全額退款' })
  isFull: boolean;
}
