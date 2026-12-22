import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';

import { MemberTierNotificationsService } from './member-tier-notifications.service.js';
import { MemberTiersService } from './member-tiers.service.js';
import { MyMemberTierController } from './my-member-tier.controller.js';

@Module({
  imports: [MailsModule],
  controllers: [MyMemberTierController],
  providers: [MemberTierNotificationsService, MemberTiersService],
  exports: [MemberTierNotificationsService, MemberTiersService],
})
export class MemberTiersModule {}
