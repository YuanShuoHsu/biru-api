import { Module } from '@nestjs/common';

import { EcpayModule } from '../ecpay/ecpay.module.js';
import { MailsModule } from '../mails/mails.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { AdminPrepaidPlansController } from './admin-prepaid-plans.controller.js';
import { AdminPrepaidPurchasesController } from './admin-prepaid-purchases.controller.js';
import { AdminPrepaidRefundsController } from './admin-prepaid-refunds.controller.js';
import { AdminPrepaidReportsController } from './admin-prepaid-reports.controller.js';
import { AdminPrepaidSettingsController } from './admin-prepaid-settings.controller.js';
import { MyPrepaidPurchasesController } from './my-prepaid-purchases.controller.js';
import { OrganizationPrepaidPurchasesController } from './organization-prepaid-purchases.controller.js';
import { PrepaidPlansController } from './prepaid-plans.controller.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidPurchasesService } from './prepaid-purchases.service.js';
import { PrepaidReportsService } from './prepaid-reports.service.js';
import { PrepaidSelfRefundService } from './prepaid-self-refund.service.js';
import { PrepaidSettingsService } from './prepaid-settings.service.js';
import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';
import { PrepaidTicketRedemptionService } from './prepaid-ticket-redemption.service.js';
import { PrepaidTicketNotificationsController } from './prepaid-ticket-notifications.controller.js';

@Module({
  imports: [EcpayModule, MailsModule, OrdersModule],
  controllers: [
    // public 要先於 :prepaidPlanId 比對
    PrepaidPlansController,
    AdminPrepaidPlansController,
    AdminPrepaidPurchasesController,
    AdminPrepaidRefundsController,
    AdminPrepaidReportsController,
    AdminPrepaidSettingsController,
    MyPrepaidPurchasesController,
    OrganizationPrepaidPurchasesController,
    PrepaidTicketNotificationsController,
  ],
  providers: [
    PrepaidPlansService,
    PrepaidPurchasesService,
    PrepaidReportsService,
    PrepaidSelfRefundService,
    PrepaidSettingsService,
    PrepaidTicketIssueService,
    PrepaidTicketRedemptionService,
    PrepaidTicketRefundService,
  ],
})
export class PrepaidPlansModule {}
