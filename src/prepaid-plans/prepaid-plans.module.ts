import { Module } from '@nestjs/common';

import { EcpayModule } from '../ecpay/ecpay.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { AdminPrepaidPlansController } from './admin-prepaid-plans.controller.js';
import { MyPrepaidPurchasesController } from './my-prepaid-purchases.controller.js';
import { OrganizationPrepaidPlansController } from './organization-prepaid-plans.controller.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';
import { PrepaidTicketRedemptionService } from './prepaid-ticket-redemption.service.js';
import { PrepaidTicketNotificationsController } from './prepaid-ticket-notifications.controller.js';

@Module({
  imports: [EcpayModule, OrdersModule],
  controllers: [
    AdminPrepaidPlansController,
    MyPrepaidPurchasesController,
    OrganizationPrepaidPlansController,
    PrepaidTicketNotificationsController,
  ],
  providers: [
    PrepaidPlansService,
    PrepaidTicketIssueService,
    PrepaidTicketRedemptionService,
  ],
})
export class PrepaidPlansModule {}
