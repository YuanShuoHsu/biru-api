import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { PointsModule } from '../points/points.module.js';
import { NotificationsModule } from '../push/notifications.module.js';

import { AdminCustomerRewardsController } from './admin-customer-rewards.controller.js';
import { CustomerRewardSettingsService } from './customer-reward-settings.service.js';
import { CustomerRewardsService } from './customer-rewards.service.js';
import { OrganizationCustomerRewardsController } from './organization-customer-rewards.controller.js';

@Module({
  imports: [MailsModule, NotificationsModule, PointsModule],
  controllers: [
    AdminCustomerRewardsController,
    OrganizationCustomerRewardsController,
  ],
  providers: [CustomerRewardSettingsService, CustomerRewardsService],
  exports: [CustomerRewardsService],
})
export class CustomerRewardsModule {}
