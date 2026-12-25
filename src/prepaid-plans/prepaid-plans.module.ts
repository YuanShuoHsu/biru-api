import { Module } from '@nestjs/common';

import { EcpayModule } from '../ecpay/ecpay.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { AdminPrepaidPlansController } from './admin-prepaid-plans.controller.js';
import { AdminPrepaidReportsController } from './admin-prepaid-reports.controller.js';
import { MyPrepaidPurchasesController } from './my-prepaid-purchases.controller.js';
import { OrganizationPrepaidPlansController } from './organization-prepaid-plans.controller.js';
import { OrganizationPrepaidPurchasesController } from './organization-prepaid-purchases.controller.js';
import { OrganizationPrepaidRefundsController } from './organization-prepaid-refunds.controller.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidPurchasesService } from './prepaid-purchases.service.js';
import { PrepaidReportsService } from './prepaid-reports.service.js';
import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';
import { PrepaidTicketRedemptionService } from './prepaid-ticket-redemption.service.js';
import { PrepaidTicketNotificationsController } from './prepaid-ticket-notifications.controller.js';

@Module({
  imports: [EcpayModule, OrdersModule],
  controllers: [
    AdminPrepaidPlansController,
    AdminPrepaidReportsController,
    MyPrepaidPurchasesController,
    OrganizationPrepaidPlansController,
    OrganizationPrepaidPurchasesController,
    OrganizationPrepaidRefundsController,
    PrepaidTicketNotificationsController,
  ],
  providers: [
    PrepaidPlansService,
    PrepaidPurchasesService,
    PrepaidReportsService,
    PrepaidTicketIssueService,
    PrepaidTicketRedemptionService,
    PrepaidTicketRefundService,
  ],
})
export class PrepaidPlansModule {}
