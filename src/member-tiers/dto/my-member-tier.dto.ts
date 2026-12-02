import { ApiProperty } from '@nestjs/swagger';

import {
  memberTierEnum,
  type MemberTier,
} from '../../db/schema/member-tiers.js';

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
}
