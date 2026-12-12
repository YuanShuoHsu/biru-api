import { Module } from '@nestjs/common';

import { LeaderboardsController } from './leaderboards.controller.js';
import { LeaderboardsService } from './leaderboards.service.js';
import { MyLeaderboardsController } from './my-leaderboards.controller.js';

@Module({
  controllers: [LeaderboardsController, MyLeaderboardsController],
  providers: [LeaderboardsService],
  exports: [LeaderboardsService],
})
export class LeaderboardsModule {}
