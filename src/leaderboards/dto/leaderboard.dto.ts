import { ApiProperty } from '@nestjs/swagger';

import type { LeaderboardBoard } from '../../db/schema/leaderboards.js';
import {
  leaderboardDisplayEnum,
  type LeaderboardDisplay,
} from '../../db/schema/users.js';

import { LeaderboardIdentityDto } from './leaderboard-profile.dto.js';
import {
  LEADERBOARD_BOARDS,
  LEADERBOARD_SCOPES,
  type LeaderboardScope,
} from './leaderboard-query.dto.js';

export const LEADERBOARD_DISPLAYS = leaderboardDisplayEnum.enumValues;

const LEADERBOARD_CURRENCY_DESCRIPTION =
  'spending 的幣別：門市榜為該門市的幣別，品牌榜只計新臺幣門市；其他榜為 null';

export class LeaderboardEntryDto {
  @ApiProperty({ description: '同分同名次（1、1、3）' })
  rank: number;
  @ApiProperty({
    description: 'spending：淨消費金額；visits：來店天數；game：小遊戲最高分',
  })
  value: number;
  @ApiProperty({ enum: LEADERBOARD_DISPLAYS, enumName: 'LeaderboardDisplay' })
  display: LeaderboardDisplay;
  @ApiProperty({ nullable: true, type: String })
  name: string | null;
  @ApiProperty({ nullable: true, type: String })
  imageUrl: string | null;
  @ApiProperty({
    description: '這個範圍的第幾位顧客；匿名時不公開，為 null',
    nullable: true,
    type: Number,
  })
  serial: number | null;
}

export class LeaderboardMilestoneDto extends LeaderboardIdentityDto {
  @ApiProperty({ description: '第幾位顧客', example: 100 })
  serial: number;
  @ApiProperty() reachedAt: Date;
}

export class LeaderboardDto {
  @ApiProperty({ example: '2026-12' })
  period: string;
  @ApiProperty({ enum: LEADERBOARD_BOARDS, enumName: 'LeaderboardBoard' })
  board: LeaderboardBoard;
  @ApiProperty({ enum: LEADERBOARD_SCOPES, enumName: 'LeaderboardScope' })
  scope: LeaderboardScope;
  @ApiProperty({
    description: LEADERBOARD_CURRENCY_DESCRIPTION,
    nullable: true,
    type: String,
  })
  currency: string | null;
  total: number;
  data: LeaderboardEntryDto[];
}

export class MyLeaderboardRankDto {
  @ApiProperty({ enum: LEADERBOARD_BOARDS, enumName: 'LeaderboardBoard' })
  board: LeaderboardBoard;
  @ApiProperty({ nullable: true, type: Number, description: '沒上榜為 null' })
  rank: number | null;
  value: number;
  @ApiProperty({
    description: LEADERBOARD_CURRENCY_DESCRIPTION,
    nullable: true,
    type: String,
  })
  currency: string | null;
  total: number;
}
