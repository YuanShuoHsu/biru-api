import { ApiProperty } from '@nestjs/swagger';

import {
  memberTierEnum,
  type MemberTier,
} from '../../db/schema/member-tiers.js';

class MemberTierGiftDto {
  @ApiProperty({ enum: memberTierEnum.enumValues, enumName: 'MemberTier' })
  tier: MemberTier;
  name: string;
  @ApiProperty({ description: '升到這一級要在 12 個月內賺到的點數' })
  requiredPoints: number;
}

export class MyMemberTierDto {
  @ApiProperty({ enum: memberTierEnum.enumValues, enumName: 'MemberTier' })
  tier: MemberTier;
  name: string;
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
  @ApiProperty({ nullable: true, type: Number })
  pointsToNextTier: number | null;
  @ApiProperty({ nullable: true, type: Number })
  pointsToRetain: number | null;
  @ApiProperty({
    description: '升到這些等級各送一張免費飲品券，同一等級 12 個月內最多送一次',
    type: [MemberTierGiftDto],
  })
  gifts: MemberTierGiftDto[];
  @ApiProperty({ description: '升級禮從升級日起幾天內有效' })
  giftValidDays: number;
}
