import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';

import { EmailCampaignSenderService } from './email-campaign-sender.service.js';
import { EmailCampaignsController } from './email-campaigns.controller.js';
import { EmailCampaignsService } from './email-campaigns.service.js';

@Module({
  imports: [MailsModule],
  controllers: [EmailCampaignsController],
  providers: [EmailCampaignSenderService, EmailCampaignsService],
  exports: [EmailCampaignSenderService],
})
export class EmailCampaignsModule {}
