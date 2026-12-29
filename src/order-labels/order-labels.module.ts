import { Module } from '@nestjs/common';

import { OrderLabelsController } from './order-labels.controller.js';
import { OrderLabelsService } from './order-labels.service.js';

@Module({
  controllers: [OrderLabelsController],
  providers: [OrderLabelsService],
  exports: [OrderLabelsService],
})
export class OrderLabelsModule {}
