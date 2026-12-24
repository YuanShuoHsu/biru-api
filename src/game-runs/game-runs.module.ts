import { Module } from '@nestjs/common';

import { LeaderboardsModule } from '../leaderboards/leaderboards.module.js';

import { GameRunsService } from './game-runs.service.js';
import { MyGameRunsController } from './my-game-runs.controller.js';

@Module({
  imports: [LeaderboardsModule],
  controllers: [MyGameRunsController],
  providers: [GameRunsService],
})
export class GameRunsModule {}
