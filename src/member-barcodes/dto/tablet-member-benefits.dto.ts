import { ApiProperty } from '@nestjs/swagger';

import { AvailableCouponDto } from '../../coupons/dto/coupon-response.dto.js';
import { PointsCouponDto } from '../../points/dto/points-response.dto.js';

export class TabletMemberBenefitsResponseDto {
  @ApiProperty({
    description: '這間門市可用的優惠券：公開券與會員錢包裡還沒用的券',
    type: [AvailableCouponDto],
  })
  coupons: AvailableCouponDto[];

  @ApiProperty({ description: '貓罐頭餘額' }) pointsBalance: number;

  @ApiProperty({
    description: '能用貓罐頭兌換、在這間門市使用的優惠券',
    type: [PointsCouponDto],
  })
  redeemableCoupons: PointsCouponDto[];

  @ApiProperty({ description: '兌換到的優惠券幾天內有效' })
  redeemedCouponValidDays: number;
}
