import { Module } from '@nestjs/common';

import { UsersModule } from '../users/users.module.js';

import { LeaderboardProfileService } from './leaderboard-profile.service.js';
import { LeaderboardsController } from './leaderboards.controller.js';
import { LeaderboardsService } from './leaderboards.service.js';
import { MyLeaderboardProfileController } from './my-leaderboard-profile.controller.js';
import { MyLeaderboardsController } from './my-leaderboards.controller.js';

@Module({
  imports: [UsersModule],
  controllers: [
    LeaderboardsController,
    MyLeaderboardProfileController,
    MyLeaderboardsController,
  ],
  providers: [LeaderboardProfileService, LeaderboardsService],
  exports: [LeaderboardsService],
})
export class LeaderboardsModule {}
