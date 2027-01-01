import { ApiProperty } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import {
  prepaidTicketStatusEnum,
  prepaidTicketTypeEnum,
  type PrepaidTicketStatus,
  type PrepaidTicketType,
} from '../../db/schema/prepaid-plans.js';

class PrepaidPlanCatalogItemDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
}

class PrepaidPlanItemDto extends PrepaidPlanCatalogItemDto {
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
}

export class PrepaidRedemptionStoreDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
}

export class PrepaidPlanResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty({ type: PrepaidPlanItemDto })
  catalogItem: PrepaidPlanItemDto;
  @ApiProperty({
    description: '品牌已停止供應這個商品；開放購買的方案也買不到',
  })
  isCatalogItemDiscontinued: boolean;
  @ApiProperty() paidQuantity: number;
  @ApiProperty() giftQuantity: number;
  @ApiProperty({ description: '一次最多能買幾組' }) maxSetQuantity: number;
  @ApiProperty() unitPrice: string;
  @ApiProperty({ description: 'unitPrice 的幣別', example: 'TWD' })
  currency: string;
  @ApiProperty() isActive: boolean;
  @ApiProperty({
    description: '現在有賣這個品項、可以兌換的門市；沒有任何門市時買不到',
    type: [PrepaidRedemptionStoreDto],
  })
  redemptionStores: PrepaidRedemptionStoreDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class PrepaidPlanListResponseDto {
  @ApiProperty({ type: [PrepaidPlanResponseDto] })
  data: PrepaidPlanResponseDto[];
  @ApiProperty() total: number;
}

export class PublicPrepaidPlanListResponseDto extends PrepaidPlanListResponseDto {
  @ApiProperty({
    description:
      '開立發票與收款的門市代稱，查手機條碼與購買後的訂單用；現在不能買時為 null',
    nullable: true,
    type: String,
  })
  sellerSlug: string | null;
}

export class PrepaidTicketResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '第幾組；一次買多組時各組分開退券' })
  setNumber: number;
  @ApiProperty({ description: '正在退券，已經不能再用' })
  isRefunding: boolean;
  @ApiProperty({
    description:
      '已被一張還沒取餐的訂單保留；status 為 unused、沒有被保留也不在退券的才能再用',
  })
  isReserved: boolean;
  @ApiProperty({
    enum: prepaidTicketTypeEnum.enumValues,
    enumName: 'PrepaidTicketType',
    enumSchema: {
      description:
        'paid 付費／gift 贈送／replacement 訂單在核銷隔天才取消時補發',
    },
  })
  type: PrepaidTicketType;
  @ApiProperty({
    enum: prepaidTicketStatusEnum.enumValues,
    enumName: 'PrepaidTicketStatus',
  })
  status: PrepaidTicketStatus;
  @ApiProperty({
    description: '綠界的票券序號，可到綠界查詢價金保管；贈送與補發的券為 null',
    nullable: true,
    type: String,
  })
  ticketNo: string | null;
}

export class MyPrepaidPurchaseResponseDto {
  @ApiProperty() orderId: string;
  @ApiProperty({ type: LocalizedTextDto }) planName: LocalizedText;
  @ApiProperty({ type: PrepaidPlanCatalogItemDto })
  catalogItem: PrepaidPlanCatalogItemDto;
  @ApiProperty() purchasedAt: Date;
  @ApiProperty({ nullable: true, type: String })
  confirmationNumber: string | null;
  @ApiProperty({
    description: '現在有賣這個品項、可以兌換的門市',
    type: [PrepaidRedemptionStoreDto],
  })
  redemptionStores: PrepaidRedemptionStoreDto[];
  @ApiProperty({
    description: '票券發行完成的時間；null 表示綠界還在發行，通常 5 分鐘內完成',
    nullable: true,
    type: Date,
  })
  issuedAt: Date | null;
  @ApiProperty({
    description: '還有能用的券，且是上次查看「我的券」之後才發好的',
  })
  isNew: boolean;
  @ApiProperty({
    description:
      '綠界拒絕發行，或付款超過 1 小時還沒發行完成；仍會自動重試，開立發票的門市已收到提醒',
  })
  isIssueOverdue: boolean;
  @ApiProperty({
    description:
      '現在能不能申請退款：還有沒用的付費或補發的券，或綠界發行不出券、可以退整筆',
  })
  isRefundable: boolean;
  @ApiProperty({
    description: '價金保管到期日；過了這天券仍可使用',
    nullable: true,
    type: String,
  })
  escrowExpiresOn: string | null;
  @ApiProperty({ type: [PrepaidTicketResponseDto] })
  tickets: PrepaidTicketResponseDto[];
}

export class PrepaidPurchasePauseDto {
  @ApiProperty({
    description:
      '短時間內自行退款太多次而暫停購買的截止時間；沒有暫停時為 null',
    nullable: true,
    type: Date,
  })
  pausedUntil: Date | null;
}
