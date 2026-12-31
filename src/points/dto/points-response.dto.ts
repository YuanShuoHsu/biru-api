import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import {
  pointTransactionTypeEnum,
  type PointTransactionType,
} from '../../db/schema/points.js';

import { CustomerCouponDto } from '../../coupons/dto/coupon-response.dto.js';

export class PointsCouponDto extends CustomerCouponDto {
  @ApiPropertyOptional({
    description: '限定店家的店名清單；null = 全部店家通用',
    nullable: true,
    type: [String],
  })
  applicableOrganizationNames?: string[] | null;
  @ApiProperty({ description: '兌換所需點數' }) pointsCost: number;
}

class PointTransactionDto {
  @ApiProperty() id: string;
  @ApiPropertyOptional({ description: 'earn 來源訂單的訂單編號' })
  confirmationNumber?: string | null;
  @ApiPropertyOptional({ description: 'redeem 兌換的優惠券代碼' })
  couponCode?: string | null;
  @ApiProperty() createdAt: Date;
  @ApiPropertyOptional() expiresAt?: Date | null;
  @ApiPropertyOptional({
    description: 'earn 來源訂單的取餐號碼，每天從 1 重編',
  })
  orderNumber?: string | null;
  @ApiPropertyOptional({ description: '交易發生店家；redeem 屬品牌層為 null' })
  organizationName?: string | null;
  @ApiProperty({
    description: 'earn 為正；redeem、revoke 為負；adjust 正負皆可',
  })
  points: number;
  @ApiProperty({
    description: '排行榜或里程碑獎勵的發放與收回；type 為 adjust，不是門市調整',
  })
  isReward: boolean;
  @ApiProperty({ enum: pointTransactionTypeEnum.enumValues })
  type: PointTransactionType;
}

export class OrganizationPointTransactionDto {
  @ApiProperty() id: string;
  @ApiProperty() createdAt: Date;
  @ApiPropertyOptional() expiresAt: Date | null;
  @ApiProperty({
    description: '排行榜或里程碑獎勵的發放與收回；type 為 adjust，沒有操作者',
  })
  isReward: boolean;
  @ApiPropertyOptional() orderId: string | null;
  @ApiPropertyOptional({
    description: '訂單編號',
    nullable: true,
    type: String,
  })
  confirmationNumber: string | null;
  @ApiPropertyOptional({ description: '取餐號碼，每天從 1 重編' })
  orderNumber: string | null;
  @ApiPropertyOptional({ description: 'adjust 的調整原因' })
  note: string | null;
  @ApiProperty({ description: 'earn 為正、revoke 為負，adjust 正負皆可' })
  points: number;
  @ApiProperty({ description: '尚未被兌換、收回或扣除的點數' })
  remainingPoints: number;
  @ApiProperty({ enum: pointTransactionTypeEnum.enumValues })
  type: PointTransactionType;
  @ApiProperty() userEmail: string;
  @ApiProperty() userName: string;
  @ApiProperty({
    description: '補扣點的操作者姓名；非 adjust 或帳號已刪除時為 null',
    nullable: true,
    type: String,
  })
  adjustedByName: string | null;
  @ApiProperty({
    description: '補扣點的操作者 email；與 adjustedByName 同時為 null',
    nullable: true,
    type: String,
  })
  adjustedByEmail: string | null;
}

export class OrganizationPointTransactionListResponseDto {
  @ApiProperty({ type: [OrganizationPointTransactionDto] })
  data: OrganizationPointTransactionDto[];
  @ApiProperty() total: number;
}

export class ExpiringPointsDto {
  @ApiProperty({ description: '當天（台灣時間）最早到期的時間' })
  expiresAt: Date;
  @ApiProperty({
    description:
      '當天（台灣時間）到期的剩餘點數，已扣除同日收回的點數，合計不超過餘額',
  })
  points: number;
}

export class MyPointsDto {
  @ApiProperty({ description: '全店家合併餘額' }) balance: number;
  @ApiProperty({
    description:
      '今天起 30 天內（台灣日期）到期的剩餘點數，依到期日分組，由近到遠',
    type: [ExpiringPointsDto],
  })
  expiringSoon: ExpiringPointsDto[];
  @ApiProperty({ type: [PointsCouponDto] })
  redeemableCoupons: PointsCouponDto[];
  @ApiProperty({ description: '兌換到的優惠券幾天內有效' })
  redeemedCouponValidDays: number;
  @ApiProperty({ type: [PointTransactionDto] })
  transactions: PointTransactionDto[];
  @ApiProperty({ description: '明細總筆數' }) transactionsTotal: number;
}

export class PublicRedeemableCouponsDto extends PickType(MyPointsDto, [
  'redeemableCoupons',
  'redeemedCouponValidDays',
] as const) {}

export class PointAdjustmentLimitDto {
  @ApiProperty({
    description:
      '非 owner 在本店對同一會員每個台灣日可補扣的合計點數上限（依門市幣別的點數比例換算，新臺幣為 NT$3,000、60 點，補點與扣點都以絕對值累計）；超過只有 owner 能做；呼叫者是 owner（含平台管理員）時為 null，不受上限限制',
    nullable: true,
    type: Number,
  })
  ownerOnlyAbovePoints: number | null;
}
