import { Module } from '@nestjs/common';

import { AdminMemberTiersController } from './admin-member-tiers.controller.js';
import { MemberTiersService } from './member-tiers.service.js';

@Module({
  controllers: [AdminMemberTiersController],
  providers: [MemberTiersService],
})
export class MemberTiersModule {}
