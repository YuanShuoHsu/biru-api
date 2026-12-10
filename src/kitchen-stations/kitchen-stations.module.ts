import { Module } from '@nestjs/common';

import { KitchenStationsController } from './kitchen-stations.controller.js';
import { KitchenStationsService } from './kitchen-stations.service.js';

@Module({
  controllers: [KitchenStationsController],
  providers: [KitchenStationsService],
})
export class KitchenStationsModule {}
