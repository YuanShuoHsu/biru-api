import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';
import { OrderPricingModule } from '../orders/order-pricing.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { SharedCartsController } from './shared-carts.controller.js';
import { SharedCartsService } from './shared-carts.service.js';

@Module({
  imports: [ImagesModule, OrderPricingModule, OrdersModule],
  controllers: [SharedCartsController],
  providers: [SharedCartsService],
  exports: [SharedCartsService],
})
export class SharedCartsModule {}
