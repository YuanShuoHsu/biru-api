import { ApiProperty } from '@nestjs/swagger';

import type { RefundChannel } from '../../db/schema/refunds.js';

import { OrderResponseDto } from './order-response.dto.js';
import { OrderTransitionDto } from './order-transition.dto.js';

export class AdminOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ isArray: true, type: OrderTransitionDto })
  availableTransitions: OrderTransitionDto[];

  @ApiProperty({
    description:
      '是否可列印消費明細；店家有沒有發票印表機要另外看 invoice-printer/status',
  })
  detailPrintable: boolean;

  @ApiProperty({
    description:
      '是否可退款；退款不走 transitions，須呼叫 orders/{orderId}/refunds',
  })
  refundable: boolean;

  @ApiProperty({
    description:
      'ecpay：可直接透過綠界退刷；manual：綠界不支援此付款方式的退款 API，系統僅登錄，需店家自行退款',
    enum: ['ecpay', 'manual'],
    enumName: 'RefundChannel',
  })
  refundChannel: RefundChannel;
}

export class AdminOrderListItemResponseDto extends AdminOrderResponseDto {
  @ApiProperty({
    description: '已確認退出的退款總額；不含結果未明的退款',
  })
  refundedAmount: string;
}

export class AdminOrderListResponseDto {
  @ApiProperty({ type: [AdminOrderListItemResponseDto] })
  data: AdminOrderListItemResponseDto[];
  @ApiProperty() total: number;
}
