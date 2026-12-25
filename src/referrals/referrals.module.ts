import { Module } from '@nestjs/common';

import { AdminReferralsController } from './admin-referrals.controller.js';
import { MyReferralController } from './my-referral.controller.js';
import { OrganizationReferralsController } from './organization-referrals.controller.js';
import { ReferralReportsService } from './referral-reports.service.js';
import { ReferralSettingsService } from './referral-settings.service.js';
import { ReferralsController } from './referrals.controller.js';
import { ReferralsService } from './referrals.service.js';

@Module({
  controllers: [
    AdminReferralsController,
    MyReferralController,
    OrganizationReferralsController,
    ReferralsController,
  ],
  providers: [
    ReferralReportsService,
    ReferralSettingsService,
    ReferralsService,
  ],
})
export class ReferralsModule {}
