import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import {
  LeaderboardMilestoneQueryDto,
  LeaderboardQueryDto,
} from './dto/leaderboard-query.dto.js';
import {
  LeaderboardDto,
  LeaderboardMilestoneDto,
} from './dto/leaderboard.dto.js';
import { LeaderboardsService } from './leaderboards.service.js';

@ApiTags('leaderboards')
@Controller('leaderboards')
export class LeaderboardsController {
  constructor(private readonly leaderboardsService: LeaderboardsService) {}

  @Get()
  @AllowAnonymous()
  @ApiOperation({
    summary: '會員排行榜（消費金額、來店天數或小遊戲分數，品牌或門市）',
  })
  list(@Query() query: LeaderboardQueryDto): Promise<LeaderboardDto> {
    return this.leaderboardsService.list(query);
  }

  @Get('milestones')
  @AllowAnonymous()
  @ApiOperation({ summary: '已達成的顧客里程碑與得主（第 1、10、100…位）' })
  listMilestones(
    @Query() query: LeaderboardMilestoneQueryDto,
  ): Promise<LeaderboardMilestoneDto[]> {
    return this.leaderboardsService.listMilestones(query);
  }
}
