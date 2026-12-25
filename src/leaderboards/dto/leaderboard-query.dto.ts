import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';

import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import {
  leaderboardBoardEnum,
  type LeaderboardBoard,
} from '../../db/schema/leaderboards.js';
import { MONTH_PATTERN } from '../../operating-costs/dto/operating-cost.dto.js';

export const LEADERBOARD_BOARDS = leaderboardBoardEnum.enumValues;

export const LEADERBOARD_SCOPES = ['brand', 'store'] as const;
export type LeaderboardScope = (typeof LEADERBOARD_SCOPES)[number];

export const ALL_TIME_PERIOD = 'all';
const PERIOD_PATTERN = new RegExp(
  `${MONTH_PATTERN.source}|^${ALL_TIME_PERIOD}$`,
);

export class LeaderboardQueryDto extends PickType(PaginationQueryDto, [
  'limit',
  'offset',
] as const) {
  @ApiProperty({ enum: LEADERBOARD_BOARDS, enumName: 'LeaderboardBoard' })
  @IsIn(LEADERBOARD_BOARDS)
  board: LeaderboardBoard;

  @ApiProperty({ enum: LEADERBOARD_SCOPES, enumName: 'LeaderboardScope' })
  @IsIn(LEADERBOARD_SCOPES)
  scope: LeaderboardScope;

  @ApiPropertyOptional({ description: 'scope 為 store 時必填' })
  @ValidateIf(({ scope }: LeaderboardQueryDto) => scope === 'store')
  @IsString()
  @IsNotEmpty()
  organizationSlug?: string;

  @ApiPropertyOptional({
    description: '月份（Asia/Taipei）或 all（歷來）；省略時為當月',
    example: '2026-12',
  })
  @IsOptional()
  @Matches(PERIOD_PATTERN)
  period?: string;
}

export class LeaderboardMilestoneQueryDto extends PickType(
  LeaderboardQueryDto,
  ['scope', 'organizationSlug'] as const,
) {}

export class MyLeaderboardQueryDto extends OmitType(LeaderboardQueryDto, [
  'board',
  'limit',
  'offset',
] as const) {}
