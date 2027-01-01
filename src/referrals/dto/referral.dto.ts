import { ApiProperty } from '@nestjs/swagger';

import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

import { CustomerCouponDto } from '../../coupons/dto/coupon-response.dto.js';

export class BindReferralDto {
  @ApiProperty({ description: '推薦碼，不分大小寫', maxLength: 32 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;
}

export class PublicReferralDto {
  @ApiProperty() code: string;
  @ApiProperty({
    description:
      '遮罩後的推薦人姓名；姓名未通過審核時為 null，前台以「朋友」稱呼',
    nullable: true,
    type: String,
  })
  referrerName: string | null;
  @ApiProperty({ description: '綁定時會拿到的首單券' })
  coupon: CustomerCouponDto;
}

export class ReferralOfferDto {
  @ApiProperty({
    description: '輸入推薦碼會拿到的首單券；null = 現在不收推薦碼',
    nullable: true,
    type: () => CustomerCouponDto,
  })
  coupon: CustomerCouponDto | null;
}

export class ReferrerRewardDto {
  @ApiProperty({ nullable: true, type: Number })
  points: number | null;
  @ApiProperty({ nullable: true, type: () => CustomerCouponDto })
  coupon: CustomerCouponDto | null;
}

export class MyReferralDto {
  @ApiProperty({ description: '我的推薦碼' }) code: string;
  @ApiProperty({
    description: '朋友看到的推薦人姓名',
    nullable: true,
    type: String,
  })
  publicName: string | null;
  @ApiProperty({ description: '朋友綁定時拿到的首單券' })
  referredCoupon: CustomerCouponDto;
  @ApiProperty({ description: '朋友首單用掉首單券並取餐後，我得到的獎勵' })
  reward: ReferrerRewardDto;
  @ApiProperty({ description: '每月最多得獎幾次' })
  monthlyRewardLimit: number;
  @ApiProperty({ description: '用我的推薦碼綁定的人數' })
  referredCount: number;
  @ApiProperty({ description: '讓我得獎的人數（不含已收回的）' })
  rewardedCount: number;
  @ApiProperty({ description: '這個月得獎的人數' })
  rewardedThisMonth: number;
  @ApiProperty({
    description:
      '現在能不能輸入別人的推薦碼；不能時前台不顯示推薦碼欄位與綁定提示',
  })
  canBind: boolean;
  @ApiProperty({ description: '要先用 LINE 驗證才能綁定' })
  verificationRequired: boolean;
  @ApiProperty({
    description: '已有沒用過的新客優惠；和首單券只能擇一使用，綁定前要提醒',
  })
  holdsNewCustomerOffer: boolean;
}

export class MyReferralResponseDto {
  @ApiProperty({
    description: 'null = 推薦功能沒有開啟',
    nullable: true,
    type: () => MyReferralDto,
  })
  referral: MyReferralDto | null;
}

export class ReferralStoreReportDto {
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;
  @ApiProperty({ description: '用推薦首單券並取餐的首單數' }) orders: number;
  @ApiProperty({ description: '這些首單折掉的金額' }) discount: string;
  @ApiProperty({ description: 'discount 的幣別', example: 'TWD' })
  currency: string;
}

export class ReferralReportQueryDto {
  @ApiProperty({ description: 'YYYY-MM', example: '2026-12' })
  @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/)
  month: string;
}

export class ReferralReportDto {
  @ApiProperty() month: string;
  @ApiProperty({ description: '當月綁定的人數' }) referred: number;
  @ApiProperty({ description: '當月綁定的人之中，已完成首次消費的人數' })
  converted: number;
  @ApiProperty({ description: '當月推薦人得獎的次數（不含已收回的）' })
  rewarded: number;
  @ApiProperty({ description: '當月發給推薦人的貓罐頭（不含已收回的）' })
  points: number;
  @ApiProperty({ description: '當月發給推薦人的優惠券張數（不含已收回的）' })
  coupons: number;
  @ApiProperty({ type: [ReferralStoreReportDto] })
  stores: ReferralStoreReportDto[];
}
