import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  LeaderboardProfileDto,
  UpdateLeaderboardProfileDto,
} from './dto/leaderboard-profile.dto.js';
import { LeaderboardProfileService } from './leaderboard-profile.service.js';

@ApiTags('leaderboards')
@Controller('users/me/leaderboard-profile')
export class MyLeaderboardProfileController {
  constructor(
    private readonly leaderboardProfileService: LeaderboardProfileService,
  ) {}

  @Get()
  @ApiOperation({ summary: '我在排行榜上的身分顯示設定' })
  get(@Session() session: UserSession): Promise<LeaderboardProfileDto> {
    return this.leaderboardProfileService.get(session.user.id);
  }

  @Patch()
  @ApiOperation({
    summary: '變更我在排行榜上的身分顯示；公開名稱或暱稱要帶 consent',
  })
  update(
    @Session() session: UserSession,
    @Body() body: UpdateLeaderboardProfileDto,
  ): Promise<LeaderboardProfileDto> {
    return this.leaderboardProfileService.update(session.user.id, body);
  }
}
