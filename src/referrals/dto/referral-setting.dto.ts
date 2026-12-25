import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import {
  CUSTOMER_REWARD_TYPES,
  type CustomerRewardType,
} from '../../customer-rewards/dto/customer-reward-setting.dto.js';

const MAX_MONTHLY_REWARDS = 1_000;
const MAX_REWARD_POINTS = 10_000;

export class UpdateReferralSettingDto {
  @ApiProperty({
    description: '關閉後不能再綁定推薦碼；已經綁定的照常發推薦人獎勵',
  })
  @IsBoolean()
  isEnabled: boolean;

  @ApiProperty({
    description: '每位推薦人每月最多得獎幾次（台灣時間）',
    maximum: MAX_MONTHLY_REWARDS,
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_MONTHLY_REWARDS)
  monthlyRewardLimit: number;

  @ApiProperty({
    description:
      '被推薦人綁定時拿到的首單券：要限首次消費，且不公開、不開放領取、不自動發放',
  })
  @IsString()
  @IsNotEmpty()
  referredCouponId: string;

  @ApiProperty({ enum: CUSTOMER_REWARD_TYPES, enumName: 'CustomerRewardType' })
  @IsIn(CUSTOMER_REWARD_TYPES)
  referrerRewardType: CustomerRewardType;

  @ApiPropertyOptional({
    description: 'referrerRewardType 為 points 時必填',
    maximum: MAX_REWARD_POINTS,
    minimum: 1,
  })
  @ValidateIf(
    ({ referrerRewardType }: UpdateReferralSettingDto) =>
      referrerRewardType === 'points',
  )
  @IsInt()
  @Min(1)
  @Max(MAX_REWARD_POINTS)
  referrerPoints?: number;

  @ApiPropertyOptional({
    description: 'referrerRewardType 為 coupon 時必填',
  })
  @ValidateIf(
    ({ referrerRewardType }: UpdateReferralSettingDto) =>
      referrerRewardType === 'coupon',
  )
  @IsString()
  @IsNotEmpty()
  referrerCouponId?: string;
}

export class ReferralSettingCouponDto {
  @ApiProperty() id: string;
  @ApiProperty() code: string;
  @ApiProperty({
    description: '現在能不能發；優惠券停用、過期、發完或改成公開時為 false',
  })
  issuable: boolean;
}

export class ReferralSettingDto {
  @ApiProperty() id: string;
  @ApiProperty() isEnabled: boolean;
  @ApiProperty() monthlyRewardLimit: number;
  @ApiProperty({
    nullable: true,
    type: () => ReferralSettingCouponDto,
    description: 'null = 還沒設定過',
  })
  referredCoupon: ReferralSettingCouponDto | null;
  @ApiProperty({
    nullable: true,
    type: () => ReferralSettingCouponDto,
  })
  referrerCoupon: ReferralSettingCouponDto | null;
  @ApiProperty({ nullable: true, type: Number })
  referrerPoints: number | null;
}
