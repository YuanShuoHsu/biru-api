import { Module } from '@nestjs/common';

import { MemberTiersService } from './member-tiers.service.js';
import { MyMemberTierController } from './my-member-tier.controller.js';

@Module({
  controllers: [MyMemberTierController],
  providers: [MemberTiersService],
  exports: [MemberTiersService],
})
export class MemberTiersModule {}
