import { Module } from '@nestjs/common';

import { AdminCustomerMilestonesController } from './admin-customer-milestones.controller.js';
import { CustomerMilestonesService } from './customer-milestones.service.js';
import { CustomerSerialsService } from './customer-serials.service.js';
import { MyCustomerSerialsController } from './my-customer-serials.controller.js';
import { OrganizationCustomerMilestonesController } from './organization-customer-milestones.controller.js';

@Module({
  controllers: [
    AdminCustomerMilestonesController,
    MyCustomerSerialsController,
    OrganizationCustomerMilestonesController,
  ],
  providers: [CustomerMilestonesService, CustomerSerialsService],
})
export class CustomerSerialsModule {}
