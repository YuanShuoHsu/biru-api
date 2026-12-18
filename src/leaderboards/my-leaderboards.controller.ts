import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { MyLeaderboardQueryDto } from './dto/leaderboard-query.dto.js';
import { MyLeaderboardRankDto } from './dto/leaderboard.dto.js';
import { LeaderboardsService } from './leaderboards.service.js';

@ApiTags('leaderboards')
@Controller('users/me/leaderboards')
export class MyLeaderboardsController {
  constructor(private readonly leaderboardsService: LeaderboardsService) {}

  @Get()
  @ApiOperation({ summary: '我在各排行榜的名次' })
  listMine(
    @Session() session: UserSession,
    @Query() query: MyLeaderboardQueryDto,
  ): Promise<MyLeaderboardRankDto[]> {
    return this.leaderboardsService.listMine(session.user.id, query);
  }
}
