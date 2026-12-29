import { Module } from '@nestjs/common';

import { PrintersModule } from '../printers/printers.module.js';

import { CloudPrntController } from './cloud-prnt.controller.js';
import { LabelPrinterController } from './label-printer.controller.js';
import { LabelPrinterService } from './label-printer.service.js';
import { OrderLabelsController } from './order-labels.controller.js';
import { OrderLabelsService } from './order-labels.service.js';

@Module({
  imports: [PrintersModule],
  controllers: [
    CloudPrntController,
    LabelPrinterController,
    OrderLabelsController,
  ],
  providers: [LabelPrinterService, OrderLabelsService],
})
export class OrderLabelsModule {}
