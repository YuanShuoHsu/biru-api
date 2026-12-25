import { Body, Controller, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { minutes, Throttle } from '@nestjs/throttler';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { GameRunDto, SubmitGameRunDto } from './dto/game-run.dto.js';
import { GameRunsService } from './game-runs.service.js';

@ApiTags('game-runs')
@Controller('users/me/game-runs')
@Throttle({ default: { limit: 30, ttl: minutes(1) } })
export class MyGameRunsController {
  constructor(private readonly gameRunsService: GameRunsService) {}

  @Post()
  @ApiOperation({ summary: '開始一局小遊戲' })
  start(@Session() session: UserSession): Promise<GameRunDto> {
    return this.gameRunsService.start(session.user.id);
  }

  @Patch(':gameRunId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '送出這一局的分數',
    description: '一局只能送一次，開局 1 小時內有效；分數不能超過經過時間',
  })
  submit(
    @Session() session: UserSession,
    @Param('gameRunId') gameRunId: string,
    @Body() { score }: SubmitGameRunDto,
  ): Promise<void> {
    return this.gameRunsService.submit(gameRunId, session.user.id, score);
  }
}
