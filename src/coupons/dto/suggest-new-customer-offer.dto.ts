import { ApiProperty, PickType } from '@nestjs/swagger';

import { ValidateCouponDto } from './validate-coupon.dto.js';

export class SuggestNewCustomerOfferDto extends PickType(ValidateCouponDto, [
  'items',
  'memberGrantId',
  'mode',
]) {}

export class SuggestNewCustomerOfferResponseDto {
  @ApiProperty({
    description: '折最多的新客優惠代碼；null = 沒有能用在這張訂單的',
    nullable: true,
    type: String,
  })
  code: string | null;
}
