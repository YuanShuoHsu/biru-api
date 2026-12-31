import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { MemberTiersModule } from '../member-tiers/member-tiers.module.js';

import { AdminPointReportsController } from './admin-point-reports.controller.js';
import { AdminPointSettingsController } from './admin-point-settings.controller.js';
import { MyPointsController } from './my-points.controller.js';
import { OrganizationPointsController } from './organization-points.controller.js';
import { PointReportsService } from './point-reports.service.js';
import { PointSettingsController } from './point-settings.controller.js';
import { PointSettingsService } from './point-settings.service.js';
import { PointsService } from './points.service.js';
import { RedeemableCouponsController } from './redeemable-coupons.controller.js';

@Module({
  imports: [MailsModule, MemberTiersModule],
  controllers: [
    AdminPointReportsController,
    AdminPointSettingsController,
    MyPointsController,
    OrganizationPointsController,
    PointSettingsController,
    RedeemableCouponsController,
  ],
  providers: [PointReportsService, PointSettingsService, PointsService],
  exports: [PointsService],
})
export class PointsModule {}
