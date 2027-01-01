import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  ecpayAttemptRefundReasonEnum,
  ecpayAttemptRefundStatusEnum,
  type EcpayAttemptRefundReason,
  type EcpayAttemptRefundStatus,
} from '../../db/schema/ecpay-payment-attempts.js';
import {
  paymentMethodEnum,
  type PaymentMethod,
} from '../../db/schema/orders.js';

const ECPAY_ATTENTION_TYPES = [
  'invoiceSettlementFailed',
  'refundUnconfirmed',
  'invoiceStuck',
  'invoiceOverdue',
  'invoiceNotVoided',
  'invoicePrintUnknown',
  'paymentProblem',
  'callbackFailed',
  'unmatchedPayment',
  'prepaidNotIssued',
  'staffMealInvoiceNotCorrected',
] as const;
export type EcpayAttentionType = (typeof ECPAY_ATTENTION_TYPES)[number];

export class EcpayUnmatchedPaymentDto {
  @ApiProperty({ description: '這筆付款的特店交易編號' })
  merchantTradeNo: string;

  @ApiProperty({ description: '綠界交易編號', nullable: true })
  tradeNo: string | null;

  @ApiProperty({ description: '實付金額', nullable: true })
  amount: string | null;

  @ApiProperty({ description: '金額的幣別' })
  currency: string;

  @ApiProperty({
    description:
      '訂單已認列的那筆付款的綠界交易編號，不能退；訂單沒有認列任何付款時為 null',
    nullable: true,
  })
  recognizedTradeNo: string | null;

  @ApiProperty({ enum: paymentMethodEnum.enumValues })
  paymentMethod: PaymentMethod;

  @ApiProperty({
    description: `退回狀態
- pending：等待自動退回
- failed：綠界拒絕退刷
- manual：沒有退款 API，需到該付款方式的平台退款`,
    enum: ecpayAttemptRefundStatusEnum.enumValues,
    enumName: 'EcpayAttemptRefundStatus',
  })
  refundStatus: EcpayAttemptRefundStatus;

  @ApiProperty({
    description: `沒有認列進訂單的原因
- duplicate：同一張訂單已由另一筆付款認列
- cancelled：付款時訂單已取消且無法恢復
- amountMismatch：通知金額與訂單不符`,
    enum: ecpayAttemptRefundReasonEnum.enumValues,
    enumName: 'EcpayAttemptRefundReason',
    nullable: true,
  })
  refundReason: EcpayAttemptRefundReason | null;
}

export class EcpayAttentionItemDto {
  @ApiProperty({
    description: `需要人工處理的類型
- invoiceSettlementFailed：退款完成但發票需人工處理（沒作廢也沒折讓，或已在綠界完成但本機沒記到）
- refundUnconfirmed：退刷送出後沒收到綠界結果，可退數量被佔住
- invoiceStuck：發票卡在開立中，查證失敗需人工到綠界後台確認
- invoiceOverdue：訂單已付款但發票遲遲沒開出來
- invoiceNotVoided：訂單已取消但發票仍是已開立（例如現金單收款後退回待付款再取消），需作廢
- invoicePrintUnknown：發票列印結果不明，需由店員確認有沒有印出來
- paymentProblem：綠界回報付款異常
- callbackFailed：綠界通知驗簽失敗或處理失敗
- unmatchedPayment：已收款但沒有認列進訂單，需要退回
- prepaidNotIssued：寄杯與餐券已付款，但綠界拒絕發行，或超過 1 小時還沒發行完成
- staffMealInvoiceNotCorrected：員工免費餐點或合作對象的招待已退掉或取消，但視為銷售的發票超過 1 小時還沒作廢或重開`,
    enum: ECPAY_ATTENTION_TYPES,
    enumName: 'EcpayAttentionType',
  })
  type: EcpayAttentionType;

  @ApiProperty({ nullable: true })
  orderId: string | null;

  @ApiProperty({ nullable: true })
  orderNumber: string | null;

  @ApiProperty({ nullable: true })
  confirmationNumber: string | null;

  @ApiProperty({ description: '錯誤訊息或補充說明', nullable: true })
  detail: string | null;

  @ApiProperty()
  occurredAt: Date;

  @ApiPropertyOptional({
    description: '只有 unmatchedPayment 有值',
    type: EcpayUnmatchedPaymentDto,
  })
  unmatchedPayment?: EcpayUnmatchedPaymentDto;
}
