import { ApiProperty } from '@nestjs/swagger';

import { MyClaimableCouponDto } from '../../coupons/dto/coupon-response.dto.js';
import { INELIGIBLE_REFUSALS } from '../partner-codes.js';

export const PARTNER_CODE_REFUSALS = [
  ...INELIGIBLE_REFUSALS,
  'alreadyClaimed',
  'expired',
  'notYetValid',
  'usedUp',
] as const;
export type PartnerCodeRefusal = (typeof PARTNER_CODE_REFUSALS)[number];

export class PublicPartnerCodeDto extends MyClaimableCouponDto {
  @ApiProperty({
    description:
      '現在不能領取的原因；null = 可以領取。未登入時只檢查期限與總上限',
    enum: PARTNER_CODE_REFUSALS,
    enumName: 'PartnerCodeRefusal',
    nullable: true,
  })
  refusal: PartnerCodeRefusal | null;
  @ApiProperty({
    description:
      '這是新客優惠，而登入的會員已有其他沒用過的新客優惠；只能擇一使用，領取前要提醒',
  })
  holdsNewCustomerOffer: boolean;
}
