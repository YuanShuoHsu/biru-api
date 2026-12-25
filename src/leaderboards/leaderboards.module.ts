import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';
import { UsersModule } from '../users/users.module.js';

import { LeaderboardProfileService } from './leaderboard-profile.service.js';
import { LeaderboardSettlementService } from './leaderboard-settlement.service.js';
import { LeaderboardsController } from './leaderboards.controller.js';
import { LeaderboardsService } from './leaderboards.service.js';
import { MyLeaderboardProfileController } from './my-leaderboard-profile.controller.js';
import { MyLeaderboardsController } from './my-leaderboards.controller.js';

@Module({
  imports: [ImagesModule, UsersModule],
  controllers: [
    LeaderboardsController,
    MyLeaderboardProfileController,
    MyLeaderboardsController,
  ],
  providers: [
    LeaderboardProfileService,
    LeaderboardSettlementService,
    LeaderboardsService,
  ],
  exports: [LeaderboardSettlementService, LeaderboardsService],
})
export class LeaderboardsModule {}
