import { ApiProperty } from '@nestjs/swagger';

import type { EcpayCallbackEndpoint } from '../../db/schema/ecpay-callback-logs.js';
import { ecpayCallbackEndpointEnum } from '../../db/schema/ecpay-callback-logs.js';
import {
  ecpayAttemptRefundStatusEnum,
  type EcpayAttemptRefundStatus,
} from '../../db/schema/ecpay-payment-attempts.js';

export class OrderPaymentNotificationDto {
  @ApiProperty({ description: '紀錄 ID' })
  id: string;

  @ApiProperty({
    description:
      'return：綠界背景付款通知；result：顧客導回時的通知；query：本站主動向綠界查證',
    enum: ecpayCallbackEndpointEnum.enumValues,
    enumName: 'EcpayCallbackEndpoint',
  })
  endpoint: EcpayCallbackEndpoint;

  @ApiProperty({ description: '綠界簽章是否驗證通過' })
  macValid: boolean;

  @ApiProperty({ description: '是否已據此更新訂單' })
  handled: boolean;

  @ApiProperty({ description: '失敗原因', nullable: true })
  error: string | null;

  @ApiProperty({ description: '發生時間' })
  createdAt: Date;

  @ApiProperty({
    description: '這筆付款沒有認列進訂單時的退回狀態',
    enum: ecpayAttemptRefundStatusEnum.enumValues,
    enumName: 'EcpayAttemptRefundStatus',
    nullable: true,
  })
  refundStatus: EcpayAttemptRefundStatus | null;

  @ApiProperty({ description: '退回失敗的原因', nullable: true })
  refundError: string | null;

  @ApiProperty({ description: '款項退回的時間', nullable: true })
  refundedAt: Date | null;

  @ApiProperty({
    description: '在後台按「已退款」結案的人員姓名；自動退刷時為 null',
    nullable: true,
  })
  refundOperatorName: string | null;

  @ApiProperty({
    description:
      '在後台按「已退款」結案的人員 email；與 refundOperatorName 同時為 null',
    nullable: true,
  })
  refundOperatorEmail: string | null;
}
