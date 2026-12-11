import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { LeaderboardQueryDto } from './dto/leaderboard-query.dto.js';
import { LeaderboardDto } from './dto/leaderboard.dto.js';
import { LeaderboardsService } from './leaderboards.service.js';

@ApiTags('leaderboards')
@Controller('leaderboards')
export class LeaderboardsController {
  constructor(private readonly leaderboardsService: LeaderboardsService) {}

  @Get()
  @AllowAnonymous()
  @ApiOperation({ summary: '會員排行榜（消費金額或來店天數，品牌或門市）' })
  list(@Query() query: LeaderboardQueryDto): Promise<LeaderboardDto> {
    return this.leaderboardsService.list(query);
  }
}
