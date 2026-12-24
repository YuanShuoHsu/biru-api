import { ApiProperty, IntersectionType, PickType } from '@nestjs/swagger';

import { OrderQuoteDto } from '../../orders/dto/order-quote.dto.js';

import { ValidateCouponDto } from './validate-coupon.dto.js';

export class SuggestNewCustomerOfferDto extends IntersectionType(
  PickType(ValidateCouponDto, ['items', 'memberGrantId', 'mode']),
  PickType(OrderQuoteDto, ['pickupTime']),
) {}

export class SuggestNewCustomerOfferResponseDto {
  @ApiProperty({
    description: '折最多的新客優惠代碼；null = 沒有能用在這張訂單的',
    nullable: true,
    type: String,
  })
  code: string | null;
}
