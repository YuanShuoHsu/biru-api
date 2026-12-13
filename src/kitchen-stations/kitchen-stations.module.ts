import { Module } from '@nestjs/common';

import { OrdersModule } from '../orders/orders.module.js';

import { KitchenStationsController } from './kitchen-stations.controller.js';
import { KitchenStationsService } from './kitchen-stations.service.js';

@Module({
  imports: [OrdersModule],
  controllers: [KitchenStationsController],
  providers: [KitchenStationsService],
})
export class KitchenStationsModule {}
