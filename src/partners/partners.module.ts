import { Module } from '@nestjs/common';

import { CouponsModule } from '../coupons/coupons.module.js';
import { MailsModule } from '../mails/mails.module.js';
import { PayrollModule } from '../payroll/payroll.module.js';

import { AdminPartnerCommissionPlansController } from './admin-partner-commission-plans.controller.js';
import { AdminPartnerReportsController } from './admin-partner-reports.controller.js';
import { AdminPartnerSettlementsController } from './admin-partner-settlements.controller.js';
import { AdminPartnersController } from './admin-partners.controller.js';
import { OrganizationPartnerReportsController } from './organization-partner-reports.controller.js';
import { PartnerCodesController } from './partner-codes.controller.js';
import { PartnerCodesService } from './partner-codes.service.js';
import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';
import { PartnerResultsController } from './partner-results.controller.js';
import { PartnerResultsService } from './partner-results.service.js';
import { PartnerReportsService } from './partner-reports.service.js';
import { PartnerSettlementsService } from './partner-settlements.service.js';
import { PartnerUsageAlertsService } from './partner-usage-alerts.service.js';
import { PartnersService } from './partners.service.js';

@Module({
  imports: [CouponsModule, MailsModule, PayrollModule],
  controllers: [
    AdminPartnerCommissionPlansController,
    AdminPartnerReportsController,
    AdminPartnerSettlementsController,
    AdminPartnersController,
    OrganizationPartnerReportsController,
    PartnerCodesController,
    PartnerResultsController,
  ],
  providers: [
    PartnerCodesService,
    PartnerCommissionPlansService,
    PartnerReportsService,
    PartnerResultsService,
    PartnerSettlementsService,
    PartnerUsageAlertsService,
    PartnersService,
  ],
  exports: [PartnerSettlementsService, PartnerUsageAlertsService],
})
export class PartnersModule {}
