import { Module } from '@nestjs/common';

import { AuthBatchService } from '../auth/auth-batch.service.js';
import { EcpayModule } from '../ecpay/ecpay.module.js';
import { ImagesModule } from '../images/images.module.js';
import { MailsModule } from '../mails/mails.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { ReservationsModule } from '../reservations/reservations.module.js';
import { WaitlistModule } from '../waitlist/waitlist.module.js';

import { MyOrganizationStatsController } from './my-organization-stats.controller.js';
import { MyOrganizationsController } from './my-organizations.controller.js';
import { OrganizationBatchController } from './organization-batch.controller.js';
import { OrganizationClosureController } from './organization-closure.controller.js';
import { OrganizationDriveThruController } from './organization-drive-thru.controller.js';
import { OrganizationMenuSettingsController } from './organization-menu-settings.controller.js';
import { OrganizationOpeningController } from './organization-opening.controller.js';
import { OrganizationOperatingTypeController } from './organization-operating-type.controller.js';
import { OrganizationPlatformAdminController } from './organization-platform-admin.controller.js';
import { OrganizationReviewSettingsController } from './organization-review-settings.controller.js';
import { OrganizationWifiController } from './organization-wifi.controller.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';
import { SpecialHoursController } from './special-hours.controller.js';
import { SpecialHoursNotificationsService } from './special-hours-notifications.service.js';
import { SpecialHoursService } from './special-hours.service.js';
import { StoreSetupController } from './store-setup.controller.js';
import { StoreSetupService } from './store-setup.service.js';

@Module({
  imports: [
    EcpayModule,
    ImagesModule,
    MailsModule,
    OrdersModule,
    ReservationsModule,
    WaitlistModule,
  ],
  controllers: [
    MyOrganizationStatsController,
    MyOrganizationsController,
    OrganizationBatchController,
    OrganizationClosureController,
    OrganizationDriveThruController,
    OrganizationMenuSettingsController,
    OrganizationOpeningController,
    OrganizationOperatingTypeController,
    OrganizationPlatformAdminController,
    OrganizationReviewSettingsController,
    OrganizationWifiController,
    OrganizationsController,
    SpecialHoursController,
    StoreSetupController,
  ],
  providers: [
    AuthBatchService,
    OrganizationsService,
    SpecialHoursNotificationsService,
    SpecialHoursService,
    StoreSetupService,
  ],
  exports: [OrganizationsService],
})
export class OrganizationsModule {}
