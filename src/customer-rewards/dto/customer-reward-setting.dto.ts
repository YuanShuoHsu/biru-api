import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import type { LeaderboardBoard } from '../../db/schema/leaderboards.js';
import { LEADERBOARD_BOARDS } from '../../leaderboards/dto/leaderboard-query.dto.js';

export const CUSTOMER_REWARD_TYPES = ['points', 'coupon'] as const;
export type CustomerRewardType = (typeof CUSTOMER_REWARD_TYPES)[number];

const MAX_NOTICE_REMAINING = 100;
const MAX_REWARD_RANK = 100;
const MAX_REWARD_POINTS = 10_000;
const MILESTONE_SERIALS = Array.from({ length: 8 }, (_, power) => 10 ** power);

class CustomerRewardPrizeDto {
  @ApiProperty({ enum: CUSTOMER_REWARD_TYPES, enumName: 'CustomerRewardType' })
  @IsIn(CUSTOMER_REWARD_TYPES)
  type: CustomerRewardType;

  @ApiPropertyOptional({
    description: 'type 為 points 時必填',
    maximum: MAX_REWARD_POINTS,
    minimum: 1,
  })
  @ValidateIf(({ type }: CustomerRewardPrizeDto) => type === 'points')
  @IsInt()
  @Min(1)
  @Max(MAX_REWARD_POINTS)
  points?: number;

  @ApiPropertyOptional({ description: 'type 為 coupon 時必填' })
  @ValidateIf(({ type }: CustomerRewardPrizeDto) => type === 'coupon')
  @IsString()
  @IsNotEmpty()
  couponId?: string;
}

export class LeaderboardRewardInputDto extends CustomerRewardPrizeDto {
  @ApiProperty({ enum: LEADERBOARD_BOARDS, enumName: 'LeaderboardBoard' })
  @IsIn(LEADERBOARD_BOARDS)
  board: LeaderboardBoard;

  @ApiProperty({
    description: '前幾名；同一個榜有多級時，每位得獎者只領名次對應的那一級',
    maximum: MAX_REWARD_RANK,
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_REWARD_RANK)
  maxRank: number;
}

export class MilestoneRewardInputDto extends CustomerRewardPrizeDto {
  @ApiProperty({ description: '第幾位顧客', enum: MILESTONE_SERIALS })
  @IsIn(MILESTONE_SERIALS)
  serial: number;
}

export class UpdateCustomerRewardSettingDto {
  @ApiProperty({
    description: '離下一個里程碑還差幾位時提醒員工，0 為不提醒',
    maximum: MAX_NOTICE_REMAINING,
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  @Max(MAX_NOTICE_REMAINING)
  milestoneNoticeRemaining: number;

  @ApiProperty({ type: [LeaderboardRewardInputDto] })
  @IsArray()
  @ArrayUnique(
    ({ board, maxRank }: LeaderboardRewardInputDto) => `${board}:${maxRank}`,
  )
  @ValidateNested({ each: true })
  @Type(() => LeaderboardRewardInputDto)
  leaderboardRewards: LeaderboardRewardInputDto[];

  @ApiProperty({ type: [MilestoneRewardInputDto] })
  @IsArray()
  @ArrayUnique(({ serial }: MilestoneRewardInputDto) => serial)
  @ValidateNested({ each: true })
  @Type(() => MilestoneRewardInputDto)
  milestoneRewards: MilestoneRewardInputDto[];
}

class CustomerRewardPrizeResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: CUSTOMER_REWARD_TYPES, enumName: 'CustomerRewardType' })
  type: CustomerRewardType;
  @ApiProperty({ nullable: true, type: Number })
  points: number | null;
  @ApiProperty({ nullable: true, type: String })
  couponId: string | null;
  @ApiProperty({ nullable: true, type: String })
  couponCode: string | null;
  @ApiProperty({
    description:
      '現在能不能發；優惠券停用、過期或發完時為 false，得獎者要等它能發時才拿得到',
  })
  issuable: boolean;
}

export class LeaderboardRewardDto extends CustomerRewardPrizeResponseDto {
  @ApiProperty({ enum: LEADERBOARD_BOARDS, enumName: 'LeaderboardBoard' })
  board: LeaderboardBoard;
  @ApiProperty() maxRank: number;
}

export class MilestoneRewardDto extends CustomerRewardPrizeResponseDto {
  @ApiProperty() serial: number;
}

export class CustomerRewardSettingDto {
  @ApiProperty() id: string;
  @ApiProperty() milestoneNoticeRemaining: number;
  @ApiProperty({ type: [LeaderboardRewardDto] })
  leaderboardRewards: LeaderboardRewardDto[];
  @ApiProperty({ type: [MilestoneRewardDto] })
  milestoneRewards: MilestoneRewardDto[];
}
