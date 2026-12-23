import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

import { PrepaidTicketResponseDto } from './prepaid-plan-response.dto.js';

export const prepaidIssueStatuses = [
  'issued',
  'issuing',
  'failed',
  'refunding',
  'refunded',
] as const;
export type PrepaidIssueStatus = (typeof prepaidIssueStatuses)[number];

export const PREPAID_PURCHASE_STRING_FILTER_FIELDS = [
  'confirmationNumber',
  'userEmail',
  'userName',
] as const;
export const PREPAID_PURCHASE_NUMBER_FILTER_FIELDS = [
  'soldQuantity',
  'usableQuantity',
] as const;
export const PREPAID_PURCHASE_DATE_FILTER_FIELDS = ['purchasedAt'] as const;
export const PREPAID_PURCHASE_ENUM_FILTER_FIELDS = ['issueStatus'] as const;
const PREPAID_PURCHASE_FILTER_FIELDS = [
  ...PREPAID_PURCHASE_STRING_FILTER_FIELDS,
  ...PREPAID_PURCHASE_NUMBER_FILTER_FIELDS,
  ...PREPAID_PURCHASE_DATE_FILTER_FIELDS,
  ...PREPAID_PURCHASE_ENUM_FILTER_FIELDS,
  'planName',
] as const;

type PrepaidPurchaseFilterField =
  (typeof PREPAID_PURCHASE_FILTER_FIELDS)[number];

const PREPAID_PURCHASE_SORT_FIELDS = [
  ...PREPAID_PURCHASE_STRING_FILTER_FIELDS,
  ...PREPAID_PURCHASE_NUMBER_FILTER_FIELDS,
  ...PREPAID_PURCHASE_DATE_FILTER_FIELDS,
] as const;

type PrepaidPurchaseSortField = (typeof PREPAID_PURCHASE_SORT_FIELDS)[number];

export class PrepaidPurchaseQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: PREPAID_PURCHASE_FILTER_FIELDS,
    enumName: 'PrepaidPurchaseFilterField',
  })
  @IsOptional()
  @IsIn(PREPAID_PURCHASE_FILTER_FIELDS)
  filterField?: PrepaidPurchaseFilterField;

  @ApiPropertyOptional({
    enum: PREPAID_PURCHASE_SORT_FIELDS,
    enumName: 'PrepaidPurchaseSortField',
    description: '省略時依購買時間新到舊排序',
  })
  @IsOptional()
  @IsIn(PREPAID_PURCHASE_SORT_FIELDS)
  sortBy?: PrepaidPurchaseSortField;
}

export class PrepaidPurchaseDto {
  @ApiProperty({ description: '購買的訂單' })
  orderId: string;

  @ApiProperty({ nullable: true, type: String })
  confirmationNumber: string | null;

  @ApiProperty({ description: '賣出這筆預購券的門市' })
  organizationId: string;

  @ApiProperty() organizationName: string;

  @ApiProperty({ nullable: true, type: String })
  userName: string | null;

  @ApiProperty({ nullable: true, type: String })
  userEmail: string | null;

  @ApiProperty({ type: LocalizedTextDto }) planName: LocalizedText;

  @ApiProperty() unitPrice: string;

  @ApiProperty({ description: '付費的張數' }) soldQuantity: number;

  @ApiProperty() giftQuantity: number;

  @ApiProperty({
    description: '還能用的張數，含贈送與補發；不含已被訂單保留或正在退券的',
  })
  usableQuantity: number;

  @ApiProperty({ description: '被還沒取餐的訂單保留的張數' })
  reservedQuantity: number;

  @ApiProperty() purchasedAt: Date;

  @ApiProperty({
    description: '票券發行完成的時間；null 表示綠界還沒發行完成',
    nullable: true,
    type: Date,
  })
  issuedAt: Date | null;

  @ApiProperty({
    description:
      '發券狀態：issued 已發行、issuing 等待綠界發行、failed 綠界拒絕發行（會自動重試）、refunding 發不出券而改為退款、退刷結果未確認、refunded 已改為退款，不再發行',
    enum: prepaidIssueStatuses,
    enumName: 'PrepaidIssueStatus',
  })
  issueStatus: PrepaidIssueStatus;

  @ApiProperty({
    description: '綠界最近一次發行失敗的原因；發行完成後為 null',
    nullable: true,
    type: String,
  })
  issueError: string | null;

  @ApiProperty({
    description: '價金保管到期日；過了這天券仍可使用，退款由店家自行退給客人',
    nullable: true,
    type: String,
  })
  escrowExpiresOn: string | null;

  @ApiProperty({
    description: '這間門市現在能不能退這筆購買；只有賣出的門市能退',
  })
  refundable: boolean;
}

export class PrepaidPurchaseListResponseDto {
  @ApiProperty({ type: [PrepaidPurchaseDto] })
  data: PrepaidPurchaseDto[];
  @ApiProperty() total: number;
}

class PrepaidRedemptionDto {
  @ApiProperty() orderId: string;

  @ApiProperty({ nullable: true, type: String })
  confirmationNumber: string | null;

  @ApiProperty({ description: '兌換的門市' })
  organizationId: string;

  @ApiProperty() organizationName: string;

  @ApiProperty({
    description: '核銷的時間；null 表示券已保留、餐點還沒做好',
    nullable: true,
    type: Date,
  })
  redeemedAt: Date | null;
}

export class PurchasedPrepaidTicketDto extends PrepaidTicketResponseDto {
  @ApiProperty({
    description: '核銷隔天才取消，已另外補發一張給客人',
  })
  isReplaced: boolean;

  @ApiProperty({ nullable: true, type: PrepaidRedemptionDto })
  redemption: PrepaidRedemptionDto | null;

  @ApiProperty({
    description:
      '綠界最近一次核銷、取消核銷或退券失敗的原因。核銷、取消核銷與結果不明的退券會自動重試；退券被拒絕的不會，要再退一次',
    nullable: true,
    type: String,
  })
  settleError: string | null;
}
