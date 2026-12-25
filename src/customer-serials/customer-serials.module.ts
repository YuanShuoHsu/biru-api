import { Module } from '@nestjs/common';

import { CustomerSerialsService } from './customer-serials.service.js';
import { MyCustomerSerialsController } from './my-customer-serials.controller.js';

@Module({
  controllers: [MyCustomerSerialsController],
  providers: [CustomerSerialsService],
})
export class CustomerSerialsModule {}
