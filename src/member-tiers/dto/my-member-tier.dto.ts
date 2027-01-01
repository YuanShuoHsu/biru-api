import { ApiProperty } from '@nestjs/swagger';

import {
  memberTierEnum,
  type MemberTier,
} from '../../db/schema/member-tiers.js';
import { MEMBER_TIER_GIFTS, type MemberTierGift } from '../member-tiers.js';

const MEMBER_TIER_GIFT_DESCRIPTION =
  '等級禮：discount 優惠券／freeDrink 免費飲品券';

class MemberTierGiftDto {
  @ApiProperty({ enum: memberTierEnum.enumValues, enumName: 'MemberTier' })
  tier: MemberTier;
  name: string;
  @ApiProperty({ description: '升到這一級要在 12 個月內賺到的貓罐頭' })
  requiredPoints: number;
  @ApiProperty({
    description: '保住這一級要從取得等級的隔天到到期日賺到的貓罐頭',
  })
  retentionPoints: number;
  @ApiProperty({
    description: '第一次之後，到期續期或降級後升回這一級時送的禮；null = 不送',
    enum: MEMBER_TIER_GIFTS,
    enumName: 'MemberTierGift',
    enumSchema: { description: MEMBER_TIER_GIFT_DESCRIPTION },
    nullable: true,
  })
  renewalGift: MemberTierGift | null;
}

export class MyMemberTierDto {
  @ApiProperty({ enum: memberTierEnum.enumValues, enumName: 'MemberTier' })
  tier: MemberTier;
  name: string;
  @ApiProperty({ description: '起始等級的名稱' })
  starterName: string;
  @ApiProperty({ nullable: true, type: Date })
  expiresAt: Date | null;
  qualifyingPoints: number;
  @ApiProperty({
    enum: memberTierEnum.enumValues,
    enumName: 'MemberTier',
    nullable: true,
  })
  nextTier: MemberTier | null;
  @ApiProperty({ nullable: true, type: String })
  nextTierName: string | null;
  @ApiProperty({
    description:
      '現在升到下一級會送的禮；null = 不送，或 12 個月內已送過該級的禮',
    enum: MEMBER_TIER_GIFTS,
    enumName: 'MemberTierGift',
    enumSchema: { description: MEMBER_TIER_GIFT_DESCRIPTION },
    nullable: true,
  })
  nextTierGift: MemberTierGift | null;
  @ApiProperty({ nullable: true, type: Number })
  pointsToNextTier: number | null;
  @ApiProperty({ nullable: true, type: Number })
  pointsToRetain: number | null;
  @ApiProperty({
    description: 'amountPerPoint、amountToRetain 與 renewalDiscount 的幣別',
    example: 'TWD',
  })
  currency: string;
  @ApiProperty({ description: '每筆訂單每滿多少元得 1 點' })
  amountPerPoint: number;
  @ApiProperty({
    description:
      '等級到期前 30 天內還沒達到保級條件時，約再消費多少元能保級；其他時候為 null',
    nullable: true,
    type: Number,
  })
  amountToRetain: number | null;
  @ApiProperty({
    description:
      '第一次升到這些等級各送一張免費飲品券；同一等級的禮 12 個月內最多送一次',
    type: [MemberTierGiftDto],
  })
  gifts: MemberTierGiftDto[];
  @ApiProperty({ description: '等級禮從發放日起幾天內有效' })
  giftValidDays: number;
  @ApiProperty({ description: '優惠券折抵多少元' })
  renewalDiscount: number;
}
